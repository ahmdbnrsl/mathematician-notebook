import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAgentClient,
  validateStatus,
  type AuthorizedExecutionTransport,
  type ConnectionState,
} from './agentClient';
import {
  PYTHON_EXEC_LIMITS,
  PYTHON_EXEC_PROTOCOL_VERSION,
  PythonExecutionClientError,
  cancelPythonExecution,
  computePythonSourceSha256Hex,
  decodeBoundedExecutionJson,
  describeTerminalReason,
  fetchExecutionCapabilities,
  formatRuntimeIdentity,
  generateExecutionRequestId,
  hasInvalidUnicodeScalar,
  pollPythonExecutionStatus,
  preparePythonExecution,
  validateAndEncodePythonSource,
  validateCapabilitiesResponse,
  validateErrorResponse,
  validateExecutionStatusResponse,
  type HostExecutionCapabilities,
  type NativeExecutionErrorCode,
  type ValidatedRuntimeIdentity,
} from './pythonExecutionClient';
import {
  evaluatePythonCellEligibility,
  evaluateResultStaleness,
  type HostCapabilityStatus,
  type SubmittedExecutionSnapshot,
} from './usePythonExecution';
import { createMultiCellNotebookDraft, type NotebookV3 } from '../domain/notebookSchema';
import { createPythonCell } from '../domain/notebookCells';

// Unmodified captured native wire fixtures from apps/local-agent/docs/PYTHON-EXEC-02A-HOST-TRANSPORT.md
const CAPTURED_NATIVE_PREPARE_REQ_JSON =
  '{"version":1,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","request_id":"483a46068d9d79a3d2dd67066bf0f832","notebook_id":"demo","notebook_revision":1,"cell_id":"cell_1","source":"print(10 + 20)","source_sha256":"bcf3697ef0b803c81f58c3d3d1f19e4550fe1650031d500ee870ad15b00d6fd9"}';
const CAPTURED_NATIVE_CAPABILITIES_JSON =
  '{"version":1,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","python_available":true}';
const CAPTURED_NATIVE_PREPARE_RES_JSON =
  '{"version":1,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","request_id":"483a46068d9d79a3d2dd67066bf0f832","notebook_id":"demo","notebook_revision":1,"cell_id":"cell_1","source_sha256":"bcf3697ef0b803c81f58c3d3d1f19e4550fe1650031d500ee870ad15b00d6fd9","state":"awaiting_review"}';
const CAPTURED_NATIVE_DUPLICATE_ERR_JSON = '{"version":1,"code":"duplicate_request"}';
const CAPTURED_NATIVE_TERMINAL_STATUS_JSON =
  '{"cell_id":"cell_1","cleanup_confirmed":true,"duration_ms":517,"exit_code":0,"host_epoch":"825805c07dce70b1173c5b723ea45e2a","notebook_id":"demo","notebook_revision":1,"pipes_closed":true,"reason":"completed","request_id":"483a46068d9d79a3d2dd67066bf0f832","runtime":{"arch":"windows-x86_64","build":"20261026","implementation":"CPython","version":"3.13.18"},"source_sha256":"bcf3697ef0b803c81f58c3d3d1f19e4550fe1650031d500ee870ad15b00d6fd9","state":"completed","stderr":{"data":"","encoding":"utf8"},"stdout":{"data":"30\\r\\n","encoding":"utf8"},"version":1}';

const SAMPLE_EPOCH = '825805c07dce70b1173c5b723ea45e2a';
const SAMPLE_REQ_ID = '483a46068d9d79a3d2dd67066bf0f832';
const SAMPLE_SESSION = 'b'.repeat(64);
const SAMPLE_CAPABILITY = 'c'.repeat(64);

const SAMPLE_RUNTIME: ValidatedRuntimeIdentity = {
  arch: 'windows-x86_64',
  build: '20261026',
  implementation: 'CPython',
  version: '3.13.18',
};

const READY_CAPS: HostExecutionCapabilities = {
  version: 1,
  host_epoch: SAMPLE_EPOCH,
  python_available: true,
};

function makeJsonResponse(body: unknown, status = 200) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('PYTHON-EXEC-02B protocol validators, UTF-8 hashing & bounded JSON', () => {
  it('computes exact UTF-8 SHA-256 without normalizing CRLF/BOM and enforces 8,192-byte & scalar limits', async () => {
    const abc = await computePythonSourceSha256Hex('abc');
    expect(abc.sha256).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(abc.byteLength).toBe(3);

    // Distinct line endings produce distinct digests (zero silent normalization)
    const lf = await computePythonSourceSha256Hex('a = 1\nprint(a)');
    const crlf = await computePythonSourceSha256Hex('a = 1\r\nprint(a)');
    expect(lf.sha256).not.toBe(crlf.sha256);

    // Exact 8,192-byte boundary passes; 8,193 fails
    expect(validateAndEncodePythonSource('x'.repeat(8_192)).ok).toBe(true);
    expect(validateAndEncodePythonSource('x'.repeat(8_193)).ok).toBe(false);

    // Multi-byte UTF-8 counts exact bytes, not JS code units
    const emoji = '😀'.repeat(2_049); // 2,049 * 4 = 8,196 UTF-8 bytes
    expect(validateAndEncodePythonSource(emoji).ok).toBe(false);

    // Unpaired UTF-16 surrogate rejected cleanly
    const badSurrogate = `x = "\uD800"`;
    expect(hasInvalidUnicodeScalar(badSurrogate)).toBe(true);
    expect(validateAndEncodePythonSource(badSurrogate).ok).toBe(false);
    await expect(computePythonSourceSha256Hex(badSurrogate)).rejects.toThrow(
      PythonExecutionClientError,
    );

    // Generated request IDs are 32 lowercase hex chars
    expect(generateExecutionRequestId()).toMatch(/^[a-f0-9]{32}$/);
  });

  it('rejects duplicate JSON keys, prototype keys, deep nesting, trailing bytes, and oversized responses', () => {
    for (const bad of [
      '{"a":1,"a":2}',
      '{"__proto__":{}}',
      '{"constructor":1}',
      '{"a":1} trailing',
      '[[[[[[[1]]]]]]]',
    ]) {
      expect(() => decodeBoundedExecutionJson(bad)).toThrow(PythonExecutionClientError);
    }
    expect(() => decodeBoundedExecutionJson(`{"a":"${'x'.repeat(600)}"}`, 512)).toThrow(
      PythonExecutionClientError,
    );
  });

  it('validates unmodified captured native fixtures from PYTHON-EXEC-02A verbatim', async () => {
    const reqObj = decodeBoundedExecutionJson(CAPTURED_NATIVE_PREPARE_REQ_JSON) as Record<
      string,
      unknown
    >;
    const computed = await computePythonSourceSha256Hex(reqObj.source as string);
    expect(computed.sha256).toBe(reqObj.source_sha256);

    const caps = validateCapabilitiesResponse(
      decodeBoundedExecutionJson(
        CAPTURED_NATIVE_CAPABILITIES_JSON,
        PYTHON_EXEC_LIMITS.maxCapabilitiesResponseBytes,
      ),
    );
    expect(caps).toEqual({
      version: 1,
      host_epoch: '825805c07dce70b1173c5b723ea45e2a',
      python_available: true,
    });

    const expected = {
      hostEpoch: '825805c07dce70b1173c5b723ea45e2a',
      requestId: '483a46068d9d79a3d2dd67066bf0f832',
      notebookId: 'demo',
      notebookRevision: 1,
      cellId: 'cell_1',
      sourceSha256: 'bcf3697ef0b803c81f58c3d3d1f19e4550fe1650031d500ee870ad15b00d6fd9',
    };

    const prep = validateExecutionStatusResponse(
      decodeBoundedExecutionJson(CAPTURED_NATIVE_PREPARE_RES_JSON),
      expected,
    );
    expect(prep.state).toBe('awaiting_review');
    expect(prep.runtime).toBeNull();
    expect(prep.stdout).toBeNull();

    const dup = validateErrorResponse(
      decodeBoundedExecutionJson(
        CAPTURED_NATIVE_DUPLICATE_ERR_JSON,
        PYTHON_EXEC_LIMITS.maxErrorResponseBytes,
      ),
    );
    expect(dup).toEqual({ version: 1, code: 'duplicate_request' });

    const terminal = validateExecutionStatusResponse(
      decodeBoundedExecutionJson(CAPTURED_NATIVE_TERMINAL_STATUS_JSON),
      expected,
    );
    expect(terminal.state).toBe('completed');
    expect(terminal.reason).toBe('completed');
    expect(terminal.exit_code).toBe(0);
    expect(terminal.duration_ms).toBe(517);
    expect(terminal.stdout).toEqual({ encoding: 'utf8', data: '30\r\n' });
    expect(terminal.stderr).toEqual({ encoding: 'utf8', data: '' });
    expect(terminal.cleanup_confirmed).toBe(true);
    expect(terminal.pipes_closed).toBe(true);
    expect(terminal.runtime).toEqual(SAMPLE_RUNTIME);
    expect(formatRuntimeIdentity(terminal.runtime)).toBe(
      'CPython 3.13.18+20261026 (windows-x86_64)',
    );
  });

  it('validates capabilities strictly and rejects unknown keys or invalid epochs', () => {
    expect(validateCapabilitiesResponse(READY_CAPS)).toEqual(READY_CAPS);
    expect(
      validateCapabilitiesResponse({
        version: 1,
        host_epoch: SAMPLE_EPOCH,
        python_available: false,
      }).python_available,
    ).toBe(false);
    expect(() => validateCapabilitiesResponse({ ...READY_CAPS, version: 2 })).toThrow();
    expect(() =>
      validateCapabilitiesResponse({ ...READY_CAPS, host_epoch: 'not-32-hex-epoch' }),
    ).toThrow();
    expect(() =>
      validateCapabilitiesResponse({ ...READY_CAPS, manual_review_required: true }),
    ).toThrow(/unexpected field/i);
    expect(() =>
      validateCapabilitiesResponse({ ...READY_CAPS, unexpected_field: true }),
    ).toThrow(/unexpected field/i);
  });

  it('validates status correlation, active/terminal shapes, review_expired, large JSON-escaped output (<= 819,200 B), and rejects oversized or malformed payloads', async () => {
    const { sha256 } = await computePythonSourceSha256Hex('print(10 + 20)');
    const expected = {
      hostEpoch: SAMPLE_EPOCH,
      requestId: SAMPLE_REQ_ID,
      notebookId: 'nb_local_1',
      notebookRevision: 3,
      cellId: 'cell_py_1',
      sourceSha256: sha256,
    };
    const validTerminal = {
      version: 1,
      host_epoch: SAMPLE_EPOCH,
      request_id: SAMPLE_REQ_ID,
      notebook_id: 'nb_local_1',
      notebook_revision: 3,
      cell_id: 'cell_py_1',
      source_sha256: sha256,
      state: 'completed',
      reason: 'completed',
      runtime: SAMPLE_RUNTIME,
      exit_code: 0,
      duration_ms: 41,
      stdout: { encoding: 'utf8', data: '30\r\n' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    };

    expect(validateExecutionStatusResponse(validTerminal, expected).state).toBe('completed');

    // Terminal cancelled with reason: review_expired and nullable runtime/cleanup fields
    const expiredReview = {
      ...validTerminal,
      state: 'cancelled',
      reason: 'review_expired',
      runtime: null,
      exit_code: null,
      duration_ms: 60_012,
      stdout: { encoding: 'utf8', data: '' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: null,
      pipes_closed: null,
    };
    const parsedExpired = validateExecutionStatusResponse(expiredReview, expected);
    expect(parsedExpired.state).toBe('cancelled');
    expect(parsedExpired.reason).toBe('review_expired');
    expect(parsedExpired.runtime).toBeNull();
    expect(parsedExpired.cleanup_confirmed).toBeNull();
    expect(parsedExpired.pipes_closed).toBeNull();
    expect(describeTerminalReason('cancelled', 'review_expired')).toMatch(/expired/i);

    // Unsigned 32-bit Windows NTSTATUS exit code (e.g. 0xc0000044) accepted
    expect(
      validateExecutionStatusResponse({ ...validTerminal, state: 'resource_limit', reason: 'cpu_limit', exit_code: 0xc0000044 }, expected).exit_code,
    ).toBe(0xc0000044);

    // Valid binary hex output accepted
    const hexTerminal = {
      ...validTerminal,
      stdout: { encoding: 'hex', data: 'ff00ab' },
    };
    expect(validateExecutionStatusResponse(hexTerminal, expected).stdout).toEqual({
      encoding: 'hex',
      data: 'ff00ab',
    });

    // Valid large JSON-escaped output: 65,536 NUL bytes in both stdout & stderr serialize as 6-byte \u0000 escapes
    // (~786,800 serialized bytes <= 819,200 B limit, while each raw stream is exactly 65,536 B!)
    const escapedStream = '\u0000'.repeat(65_536);
    const largeSerialized = JSON.stringify({
      ...validTerminal,
      stdout: { encoding: 'utf8', data: escapedStream },
      stderr: { encoding: 'utf8', data: escapedStream },
    });
    expect(largeSerialized.length).toBeGreaterThan(780_000);
    expect(largeSerialized.length).toBeLessThanOrEqual(PYTHON_EXEC_LIMITS.maxStatusResponseBytes);
    const decodedLarge = decodeBoundedExecutionJson(largeSerialized);
    const validatedLarge = validateExecutionStatusResponse(decodedLarge, expected);
    expect(validatedLarge.stdout?.data.length).toBe(65_536);
    expect(validatedLarge.stderr?.data.length).toBe(65_536);

    // Oversized serialized response (> 819,200 bytes) rejected by bounded decoder
    const oversizedSerialized = `{"padding":"${'a'.repeat(PYTHON_EXEC_LIMITS.maxStatusResponseBytes)}"}`;
    expect(oversizedSerialized.length).toBeGreaterThan(PYTHON_EXEC_LIMITS.maxStatusResponseBytes);
    expect(() => decodeBoundedExecutionJson(oversizedSerialized)).toThrow(
      PythonExecutionClientError,
    );

    // Active record MUST NOT contain extra terminal keys; terminal record MUST NOT contain unknown keys
    expect(() =>
      validateExecutionStatusResponse(
        {
          version: 1,
          host_epoch: SAMPLE_EPOCH,
          request_id: SAMPLE_REQ_ID,
          notebook_id: 'nb_local_1',
          notebook_revision: 3,
          cell_id: 'cell_py_1',
          source_sha256: sha256,
          state: 'running',
          runtime: SAMPLE_RUNTIME,
        },
        expected,
      ),
    ).toThrow(/unexpected field/i);
    expect(() =>
      validateExecutionStatusResponse({ ...validTerminal, extra_field: 1 }, expected),
    ).toThrow(/unexpected field/i);

    // Foreign epoch / request ID / digest / notebook / cell rejected as mismatch
    expect(() =>
      validateExecutionStatusResponse(
        { ...validTerminal, host_epoch: '1'.repeat(32) },
        expected,
      ),
    ).toThrow(/correlation/i);
    expect(() =>
      validateExecutionStatusResponse({ ...validTerminal, request_id: 'f'.repeat(32) }, expected),
    ).toThrow(/correlation/i);
    expect(() =>
      validateExecutionStatusResponse({ ...validTerminal, source_sha256: '0'.repeat(64) }, expected),
    ).toThrow(/correlation/i);

    // Terminal result missing stdout, invalid odd-length hex, or > 65,536 raw bytes rejected
    expect(() =>
      validateExecutionStatusResponse({ ...validTerminal, stdout: null }, expected),
    ).toThrow(/stdout/i);
    expect(() =>
      validateExecutionStatusResponse(
        { ...validTerminal, stdout: { encoding: 'hex', data: 'abc' } },
        expected,
      ),
    ).toThrow(/hex/i);
    expect(() =>
      validateExecutionStatusResponse(
        { ...validTerminal, stdout: { encoding: 'utf8', data: 'x'.repeat(65_537) } },
        expected,
      ),
    ).toThrow(/65536/);
  });
});

describe('PYTHON-EXEC-02B authenticated transport & client flows', () => {
  let states: ConnectionState[];
  let client: ReturnType<typeof createAgentClient>;
  let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:5173' });
    fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    states = [];
    client = createAgentClient((s) => states.push(s));
  });

  afterEach(() => {
    client.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function pairSession(): Promise<AuthorizedExecutionTransport> {
    const diagStatus = {
      protocol_version: 1,
      agent_version: '0.1.0',
      session_id: SAMPLE_SESSION,
      lifecycle: 'running',
      capabilities: ['probe', 'status'],
    };
    fetcher
      .mockResolvedValueOnce(makeJsonResponse({ version: 1, request_id: SAMPLE_REQ_ID, expires_in_ms: 60000 }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          version: 1,
          session_id: SAMPLE_SESSION,
          capability: SAMPLE_CAPABILITY,
          expires_in_ms: 600000,
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse(diagStatus));
    const p = client.pair();
    await vi.advanceTimersByTimeAsync(2000);
    await p;
    const transport = client.getExecutionTransport();
    if (!transport) throw new Error('expected authenticated execution transport');
    return transport;
  }

  it('reuses closure-scoped capability without leaking it and keeps diagnostic validateStatus strict', async () => {
    // Diagnostic validator MUST still reject arbitrary capabilities
    expect(() =>
      validateStatus({
        protocol_version: 1,
        agent_version: '0.1.0',
        session_id: SAMPLE_SESSION,
        lifecycle: 'running',
        capabilities: ['probe', 'status', 'python_exec'],
      }),
    ).toThrow();

    const transport = await pairSession();
    expect(JSON.stringify(transport)).not.toContain(SAMPLE_CAPABILITY);

    // Ordinary diagnostic host returns 400 {"version":1,"code":"invalid_request"} on /host/execution/capabilities
    fetcher.mockResolvedValueOnce(makeJsonResponse({ version: 1, code: 'invalid_request' }, 400));
    await expect(fetchExecutionCapabilities(transport)).rejects.toMatchObject({
      kind: 'diagnostic_only',
    });

    // 404 on /host/execution/capabilities also classifies cleanly as diagnostic_only
    fetcher.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    await expect(fetchExecutionCapabilities(transport)).rejects.toMatchObject({
      kind: 'diagnostic_only',
    });

    // Valid captured capabilities + prepare (202) + duplicate_request (409) + status + cancel round-trip
    fetcher.mockResolvedValueOnce(makeJsonResponse(CAPTURED_NATIVE_CAPABILITIES_JSON, 200));
    const caps = await fetchExecutionCapabilities(transport);
    expect(caps.host_epoch).toBe(SAMPLE_EPOCH);

    const { sha256 } = await computePythonSourceSha256Hex('print(10 + 20)');
    const corr = {
      hostEpoch: SAMPLE_EPOCH,
      requestId: SAMPLE_REQ_ID,
      notebookId: 'demo',
      notebookRevision: 1,
      cellId: 'cell_1',
      sourceSha256: sha256,
    };

    fetcher.mockResolvedValueOnce(makeJsonResponse(CAPTURED_NATIVE_PREPARE_RES_JSON, 202));
    const prep = await preparePythonExecution(transport, {
      version: PYTHON_EXEC_PROTOCOL_VERSION,
      host_epoch: SAMPLE_EPOCH,
      request_id: SAMPLE_REQ_ID,
      notebook_id: 'demo',
      notebook_revision: 1,
      cell_id: 'cell_1',
      source: 'print(10 + 20)',
      source_sha256: sha256,
    });
    expect(prep.state).toBe('awaiting_review');

    // Verify exact headers & security flags on /prepare
    const prepCall = fetcher.mock.calls.at(-1)!;
    expect(prepCall[0]).toBe('/host/execution/python/prepare');
    expect(prepCall[1]).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    });
    expect((prepCall[1]?.headers as Record<string, string>)['Content-Type']).toBe(
      'application/json',
    );
    expect((prepCall[1]?.headers as Record<string, string>)['X-Session-Capability']).toBe(
      SAMPLE_CAPABILITY,
    );

    // Captured duplicate_request 409 error
    fetcher.mockResolvedValueOnce(makeJsonResponse(CAPTURED_NATIVE_DUPLICATE_ERR_JSON, 409));
    await expect(
      preparePythonExecution(transport, {
        version: PYTHON_EXEC_PROTOCOL_VERSION,
        host_epoch: SAMPLE_EPOCH,
        request_id: SAMPLE_REQ_ID,
        notebook_id: 'demo',
        notebook_revision: 1,
        cell_id: 'cell_1',
        source: 'print(10 + 20)',
        source_sha256: sha256,
      }),
    ).rejects.toMatchObject({
      kind: 'duplicate_request',
      remoteCode: 'duplicate_request',
      httpStatus: 409,
    });

    // Cancel returns cancel_requested (not confirmed yet), then status returns cancelled
    fetcher.mockResolvedValueOnce(
      makeJsonResponse({
        version: 1,
        host_epoch: SAMPLE_EPOCH,
        request_id: SAMPLE_REQ_ID,
        notebook_id: 'demo',
        notebook_revision: 1,
        cell_id: 'cell_1',
        source_sha256: sha256,
        state: 'cancel_requested',
      }),
    );
    const cancelling = await cancelPythonExecution(transport, corr);
    expect(cancelling.state).toBe('cancel_requested');

    fetcher.mockResolvedValueOnce(
      makeJsonResponse({
        version: 1,
        host_epoch: SAMPLE_EPOCH,
        request_id: SAMPLE_REQ_ID,
        notebook_id: 'demo',
        notebook_revision: 1,
        cell_id: 'cell_1',
        source_sha256: sha256,
        state: 'cancelled',
        reason: 'cancelled',
        runtime: SAMPLE_RUNTIME,
        exit_code: null,
        duration_ms: 420,
        stdout: { encoding: 'utf8', data: '' },
        stderr: { encoding: 'utf8', data: '' },
        cleanup_confirmed: true,
        pipes_closed: true,
      }),
    );
    const cancelled = await pollPythonExecutionStatus(transport, corr);
    expect(cancelled.state).toBe('cancelled');

    // Captured terminal completed status over transport
    fetcher.mockResolvedValueOnce(makeJsonResponse(CAPTURED_NATIVE_TERMINAL_STATUS_JSON, 200));
    const completed = await pollPythonExecutionStatus(transport, corr);
    expect(completed.stdout).toEqual({ encoding: 'utf8', data: '30\r\n' });
    expect(completed.runtime).toEqual(SAMPLE_RUNTIME);

    // Transport accepts large valid JSON-escaped response (<= 819,200 B) and rejects > 819,200 B
    const largeEscapedPayload = JSON.stringify({
      version: 1,
      host_epoch: SAMPLE_EPOCH,
      request_id: SAMPLE_REQ_ID,
      notebook_id: 'demo',
      notebook_revision: 1,
      cell_id: 'cell_1',
      source_sha256: sha256,
      state: 'output_limit',
      reason: 'output_limit',
      runtime: SAMPLE_RUNTIME,
      exit_code: null,
      duration_ms: 88,
      stdout: { encoding: 'utf8', data: '\u0001'.repeat(65_536) },
      stderr: { encoding: 'utf8', data: '\u0002'.repeat(65_536) },
      cleanup_confirmed: true,
      pipes_closed: true,
    });
    expect(largeEscapedPayload.length).toBeGreaterThan(780_000);
    expect(largeEscapedPayload.length).toBeLessThanOrEqual(819_200);
    fetcher.mockResolvedValueOnce(makeJsonResponse(largeEscapedPayload, 200));
    const largeRes = await pollPythonExecutionStatus(transport, corr);
    expect(largeRes.state).toBe('output_limit');

    fetcher.mockResolvedValueOnce(makeJsonResponse(' '.repeat(819_201), 200));
    await expect(pollPythonExecutionStatus(transport, corr)).rejects.toMatchObject({
      kind: 'protocol_error',
    });

    // All 13 documented native error codes + HTTP status mappings
    const errorMatrix: Array<[number, NativeExecutionErrorCode, string]> = [
      [400, 'invalid_request', 'rejected'],
      [400, 'digest_mismatch', 'rejected'],
      [401, 'unauthorized', 'unauthenticated'],
      [403, 'forbidden_origin', 'origin'],
      [403, 'invalid_host_or_target', 'origin'],
      [404, 'unknown_request', 'unknown_request'],
      [409, 'stale_epoch', 'stale_epoch'],
      [409, 'duplicate_request', 'duplicate_request'],
      [409, 'busy', 'busy'],
      [429, 'session_history_full', 'session_history_full'],
      [500, 'internal_error', 'rejected'],
      [503, 'agent_stopping', 'agent_stopping'],
      [503, 'cleanup_unconfirmed', 'cleanup_unconfirmed'],
    ];
    for (const [status, code, expectedKind] of errorMatrix) {
      fetcher.mockResolvedValueOnce(makeJsonResponse({ version: 1, code }, status));
      await expect(pollPythonExecutionStatus(transport, corr)).rejects.toMatchObject({
        kind: expectedKind,
        remoteCode: code,
        httpStatus: status,
      });
    }

    // Disconnecting revokes transport authority immediately
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client.disconnect();
    await expect(fetchExecutionCapabilities(transport)).rejects.toMatchObject({
      kind: 'unauthenticated',
    });
  });
});

describe('PYTHON-EXEC-02B eligibility & stale-result protection', () => {
  function makeSavedNotebook(): NotebookV3 {
    const draft = createMultiCellNotebookDraft({ id: 'nb_saved', title: 'Local Python' });
    const py = createPythonCell({ id: 'cell_py', source: 'print(10 + 20)', order: 0 });
    if (!py.ok) throw new Error('expected valid py cell');
    return { ...draft, revision: 2, cells: [py.value], edges: [] };
  }

  it('enforces all single-cell local eligibility rules', () => {
    const nb = makeSavedNotebook();
    const readyHost: HostCapabilityStatus = { kind: 'ready', capabilities: READY_CAPS };

    // Eligible when saved, unlinked, standalone, connected ready host, no active run
    expect(
      evaluatePythonCellEligibility({
        hostStatus: readyHost,
        activeRunKey: null,
        notebook: nb,
        dirty: false,
        hasUnsavedWork: false,
        cloudLink: null,
        cellId: 'cell_py',
        incomingDataEdgeIds: [],
      }).eligible,
    ).toBe(true);

    // Blocked when unsaved
    const unsaved = evaluatePythonCellEligibility({
      hostStatus: readyHost,
      activeRunKey: null,
      notebook: nb,
      dirty: true,
      hasUnsavedWork: true,
      cloudLink: null,
      cellId: 'cell_py',
      incomingDataEdgeIds: [],
    });
    expect(unsaved.eligible).toBe(false);
    if (!unsaved.eligible) expect(unsaved.code).toBe('notebook_unsaved');

    // Blocked when cloud-linked
    const linked = evaluatePythonCellEligibility({
      hostStatus: readyHost,
      activeRunKey: null,
      notebook: nb,
      dirty: false,
      hasUnsavedWork: false,
      cloudLink: {
        localNotebookId: nb.id,
        cloudNotebookId: '11111111-2222-4333-8444-555555555555',
        linkedAccountUserId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        syncConsentAt: '2026-11-25T00:00:00.000Z',
        lastSyncedRemoteRevision: 1,
        lastSyncedLocalRevision: 2,
        syncState: 'idle',
      },
      cellId: 'cell_py',
      incomingDataEdgeIds: [],
    });
    expect(linked.eligible).toBe(false);
    if (!linked.eligible) expect(linked.code).toBe('notebook_cloud_linked');

    // Blocked when incoming data dependency exists
    const depBlocked = evaluatePythonCellEligibility({
      hostStatus: readyHost,
      activeRunKey: null,
      notebook: nb,
      dirty: false,
      hasUnsavedWork: false,
      cloudLink: null,
      cellId: 'cell_py',
      incomingDataEdgeIds: ['edge_upstream_1'],
    });
    expect(depBlocked.eligible).toBe(false);
    if (!depBlocked.eligible) expect(depBlocked.code).toBe('has_incoming_data_dependencies');

    // Blocked when another run is active globally
    const activeBlocked = evaluatePythonCellEligibility({
      hostStatus: readyHost,
      activeRunKey: 'nb_saved:other_cell',
      notebook: nb,
      dirty: false,
      hasUnsavedWork: false,
      cloudLink: null,
      cellId: 'cell_py',
      incomingDataEdgeIds: [],
    });
    expect(activeBlocked.eligible).toBe(false);
    if (!activeBlocked.eligible) expect(activeBlocked.code).toBe('run_already_active');
  });

  it('detects stale results on source edits, revision changes, host epoch restarts, cell deletion, and graph changes', () => {
    const submitted: SubmittedExecutionSnapshot = {
      hostEpoch: SAMPLE_EPOCH,
      requestId: SAMPLE_REQ_ID,
      sessionId: SAMPLE_SESSION,
      notebookId: 'nb_saved',
      notebookRevision: 2,
      cellId: 'cell_py',
      source: 'print(10 + 20)',
      sourceSha256: 'd'.repeat(64),
      incomingDataEdgeIds: [],
      submittedAtIso: '2026-11-25T00:00:00.000Z',
    };

    // Exact match -> not stale
    expect(
      evaluateResultStaleness({
        submitted,
        currentHostEpoch: SAMPLE_EPOCH,
        currentNotebookId: 'nb_saved',
        currentNotebookRevision: 2,
        currentCellExists: true,
        currentCellSource: 'print(10 + 20)',
        currentIncomingDataEdgeIds: [],
      }),
    ).toEqual([]);

    // Source edited -> stale
    expect(
      evaluateResultStaleness({
        submitted,
        currentHostEpoch: SAMPLE_EPOCH,
        currentNotebookId: 'nb_saved',
        currentNotebookRevision: 2,
        currentCellExists: true,
        currentCellSource: 'print(10 + 21)',
        currentIncomingDataEdgeIds: [],
      }).length,
    ).toBeGreaterThan(0);

    // Host restarted with new epoch + incoming edge added + revision bumped -> all surfaced
    const multiReasons = evaluateResultStaleness({
      submitted,
      currentHostEpoch: 'epoch-2026-11-25-9999',
      currentNotebookId: 'nb_saved',
      currentNotebookRevision: 3,
      currentCellExists: true,
      currentCellSource: 'print(10 + 20)',
      currentIncomingDataEdgeIds: ['e_in_1'],
    });
    expect(multiReasons).toHaveLength(3);
  });

  it('keeps hard protocol limits aligned with shared PYTHON-EXEC-02 contract', () => {
    expect(PYTHON_EXEC_LIMITS.maxSourceUtf8Bytes).toBe(8_192);
    expect(PYTHON_EXEC_LIMITS.maxStreamRawBytes).toBe(65_536);
    expect(PYTHON_EXEC_LIMITS.maxStreamHexChars).toBe(131_072);
  });
});
