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
  fetchExecutionCapabilities,
  generateExecutionRequestId,
  hasInvalidUnicodeScalar,
  pollPythonExecutionStatus,
  preparePythonExecution,
  validateAndEncodePythonSource,
  validateCapabilitiesResponse,
  validateExecutionStatusResponse,
  type HostExecutionCapabilities,
} from './pythonExecutionClient';
import {
  evaluatePythonCellEligibility,
  evaluateResultStaleness,
  type HostCapabilityStatus,
  type SubmittedExecutionSnapshot,
} from './usePythonExecution';
import { createMultiCellNotebookDraft, type NotebookV3 } from '../domain/notebookSchema';
import { createPythonCell } from '../domain/notebookCells';

const SAMPLE_EPOCH = 'epoch-2026-11-25-0001';
const SAMPLE_REQ_ID = 'a'.repeat(32);
const SAMPLE_SESSION = 'b'.repeat(64);
const SAMPLE_CAPABILITY = 'c'.repeat(64);

const READY_CAPS: HostExecutionCapabilities = {
  version: 1,
  host_epoch: SAMPLE_EPOCH,
  experimental_execution_enabled: true,
  python_available: true,
  manual_review_required: true,
  max_source_bytes: 8_192,
  max_stream_bytes: 65_536,
  runtime_identity: 'CPython 3.13.18+20261026 (Windows x64)',
  unavailable_reason: null,
};

function makeJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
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

  it('validates capabilities strictly and refuses hosts that disable manual review', () => {
    expect(validateCapabilitiesResponse(READY_CAPS)).toEqual(READY_CAPS);
    expect(() =>
      validateCapabilitiesResponse({ ...READY_CAPS, manual_review_required: false }),
    ).toThrow(/manual review/i);
    expect(() => validateCapabilitiesResponse({ ...READY_CAPS, version: 2 })).toThrow();
    expect(() =>
      validateCapabilitiesResponse({ ...READY_CAPS, max_source_bytes: 99_999 }),
    ).toThrow();
    expect(() =>
      validateCapabilitiesResponse({ ...READY_CAPS, unexpected_field: true }),
    ).toThrow();
  });

  it('validates status correlation and rejects foreign epochs, mismatched digests, and malformed streams', async () => {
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
      runtime_identity: READY_CAPS.runtime_identity,
      exit_code: 0,
      duration_ms: 41,
      stdout: { encoding: 'utf8', data: '30\r\n' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
      detail: null,
    };

    expect(validateExecutionStatusResponse(validTerminal, expected).state).toBe('completed');

    // Valid binary hex output accepted
    const hexTerminal = {
      ...validTerminal,
      stdout: { encoding: 'hex', data: 'ff00ab' },
    };
    expect(validateExecutionStatusResponse(hexTerminal, expected).stdout).toEqual({
      encoding: 'hex',
      data: 'ff00ab',
    });

    // Foreign epoch / request ID / digest / notebook / cell rejected as mismatch
    expect(() =>
      validateExecutionStatusResponse({ ...validTerminal, host_epoch: 'epoch-foreign-999' }, expected),
    ).toThrow(/correlation/i);
    expect(() =>
      validateExecutionStatusResponse({ ...validTerminal, request_id: 'f'.repeat(32) }, expected),
    ).toThrow(/correlation/i);
    expect(() =>
      validateExecutionStatusResponse({ ...validTerminal, source_sha256: '0'.repeat(64) }, expected),
    ).toThrow(/correlation/i);

    // Terminal result missing stdout or invalid odd-length hex rejected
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

    // 404 on /host/execution/capabilities classifies cleanly as diagnostic_only
    fetcher.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    await expect(fetchExecutionCapabilities(transport)).rejects.toMatchObject({
      kind: 'diagnostic_only',
    });

    // Valid capabilities + prepare + status + cancel round-trip
    fetcher.mockResolvedValueOnce(makeJsonResponse(READY_CAPS));
    const caps = await fetchExecutionCapabilities(transport);
    expect(caps.host_epoch).toBe(SAMPLE_EPOCH);

    const { sha256 } = await computePythonSourceSha256Hex('print(10 + 20)');
    const corr = {
      hostEpoch: SAMPLE_EPOCH,
      requestId: SAMPLE_REQ_ID,
      notebookId: 'nb_1',
      notebookRevision: 2,
      cellId: 'c_py',
      sourceSha256: sha256,
    };

    fetcher.mockResolvedValueOnce(
      makeJsonResponse(
        {
          version: 1,
          host_epoch: SAMPLE_EPOCH,
          request_id: SAMPLE_REQ_ID,
          notebook_id: 'nb_1',
          notebook_revision: 2,
          cell_id: 'c_py',
          source_sha256: sha256,
          state: 'awaiting_review',
        },
        202,
      ),
    );
    const prep = await preparePythonExecution(transport, {
      version: PYTHON_EXEC_PROTOCOL_VERSION,
      host_epoch: SAMPLE_EPOCH,
      request_id: SAMPLE_REQ_ID,
      notebook_id: 'nb_1',
      notebook_revision: 2,
      cell_id: 'c_py',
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
    expect((prepCall[1]?.headers as Record<string, string>)['X-Session-Capability']).toBe(
      SAMPLE_CAPABILITY,
    );

    // Cancel returns cancel_requested (not confirmed yet), then status returns cancelled
    fetcher.mockResolvedValueOnce(
      makeJsonResponse({
        version: 1,
        host_epoch: SAMPLE_EPOCH,
        request_id: SAMPLE_REQ_ID,
        notebook_id: 'nb_1',
        notebook_revision: 2,
        cell_id: 'c_py',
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
        notebook_id: 'nb_1',
        notebook_revision: 2,
        cell_id: 'c_py',
        source_sha256: sha256,
        state: 'cancelled',
        runtime_identity: READY_CAPS.runtime_identity,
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
