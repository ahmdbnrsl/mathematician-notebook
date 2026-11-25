import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAgentClient,
  validateStatus,
  type AuthorizedExecutionTransport,
  type ConnectionState,
} from './agentClient';
import {
  LEAN_EXEC_LIMITS,
  LEAN_EXEC_PROTOCOL_VERSION,
  cancelLeanExecution,
  computeLeanSourceSha256Hex,
  deriveLeanMathematicalOutcome,
  describeLeanTerminalReason,
  fetchLeanCapabilities,
  formatRuntimeIdentity,
  parseLeanDiagnostics,
  pollLeanExecutionStatus,
  prepareLeanExecution,
  validateLeanCapabilitiesResponse,
  validateLeanExecutionStatusResponse,
  type LeanCapabilitiesResponse,
} from './leanExecutionClient';
import {
  PythonExecutionClientError,
  decodeBoundedExecutionJson,
  type ValidatedRuntimeIdentity,
} from './pythonExecutionClient';
import {
  evaluateLeanCellEligibility,
  evaluateLeanResultStaleness,
  type LeanHostCapabilityStatus,
  type SubmittedLeanSnapshot,
} from './useLeanExecution';
import { evaluatePythonCellEligibility, type HostCapabilityStatus } from './usePythonExecution';
import { createMultiCellNotebookDraft, type NotebookV3 } from '../domain/notebookSchema';
import { createLeanCell, createPythonCell } from '../domain/notebookCells';

// Unmodified captured native release Chromium fixtures from ASTRA-0002 and ASTRA-0003
const CAPTURED_LEAN_CAPABILITIES_JSON =
  '{"host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","lean_available":true,"version":1}';
const CAPTURED_LEAN_ACTIVE_MODUS_JSON =
  '{"cell_id":"cell_1","host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"request_id":"7eb38299cce17fa968901b55729a3b86","source_sha256":"9a64c84fb1bad9065ae7880f2ef9923ef337c97aa7cef7eff3306f28045b0e77","state":"awaiting_review","version":1}';
const CAPTURED_LEAN_TERMINAL_MODUS_JSON =
  '{"cell_id":"cell_1","cleanup_confirmed":true,"duration_ms":1251,"exit_code":0,"host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"pipes_closed":true,"reason":"completed","request_id":"7eb38299cce17fa968901b55729a3b86","runtime":{"arch":"x86_64-w64-windows-gnu","build":"eb6cafb7290e8bd5f2937522d8d804f58f02bafc","implementation":"Lean","version":"4.35.0"},"source_sha256":"9a64c84fb1bad9065ae7880f2ef9923ef337c97aa7cef7eff3306f28045b0e77","state":"completed","stderr":{"data":"","encoding":"utf8"},"stdout":{"data":"","encoding":"utf8"},"version":1}';
const CAPTURED_LEAN_TERMINAL_INVALID_JSON =
  '{"cell_id":"cell_1","cleanup_confirmed":true,"duration_ms":1234,"exit_code":1,"host_epoch":"5203a7593d561cfeae6088ef28b5cdfc","notebook_id":"demo","notebook_revision":1,"pipes_closed":true,"reason":"lean_error","request_id":"26862c03b473afe305ef5af3d7a16461","runtime":{"arch":"x86_64-w64-windows-gnu","build":"eb6cafb7290e8bd5f2937522d8d804f58f02bafc","implementation":"Lean","version":"4.35.0"},"source_sha256":"769d455cb265d441364354ebe5f9c0223883acf656c053f23aa4c4f2b3531604","state":"lean_error","stderr":{"data":"","encoding":"utf8"},"stdout":{"data":"{\\"caption\\":\\"\\",\\"data\\":\\"Tactic `rfl` failed: Expected the goal to be a binary relation\\\\n\\\\nHint: Reflexivity tactics can only be used on goals of the form `x ~ x` or `R x x`\\\\n\\\\n⊢ False\\",\\"endPos\\":{\\"column\\":25,\\"line\\":1},\\"fileName\\":\\"Cell.lean\\",\\"isSilent\\":false,\\"keepFullRange\\":false,\\"kind\\":\\"[anonymous]\\",\\"pos\\":{\\"column\\":22,\\"line\\":1},\\"severity\\":\\"error\\"}\\n","encoding":"utf8"},"version":1}';
const CAPTURED_LEAN_SORRY_DIAG_LINE =
  '{"caption":"","data":"declaration uses `sorry`","endPos":{"column":7,"line":1},"fileName":"Cell.lean","isSilent":false,"keepFullRange":false,"kind":"hasSorry","pos":{"column":0,"line":1},"severity":"warning"}';

const SAMPLE_EPOCH = '5203a7593d561cfeae6088ef28b5cdfc';
const SAMPLE_REQ_ID = '7eb38299cce17fa968901b55729a3b86';
const SAMPLE_SESSION = 'b'.repeat(64);
const SAMPLE_CAPABILITY = 'c'.repeat(64);

const LEAN_RUNTIME: ValidatedRuntimeIdentity = {
  arch: 'x86_64-w64-windows-gnu',
  build: 'eb6cafb7290e8bd5f2937522d8d804f58f02bafc',
  implementation: 'Lean',
  version: '4.35.0',
};

const READY_LEAN_CAPS: LeanCapabilitiesResponse = {
  version: 1,
  host_epoch: SAMPLE_EPOCH,
  lean_available: true,
};

function makeJsonResponse(body: unknown, status = 200) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('LEAN-EXEC-01B protocol validators & captured native fixtures (ASTRA-0002 / ASTRA-0003)', () => {
  it('validates unmodified captured native Lean capabilities, active, completed, and lean_error records verbatim', () => {
    const caps = validateLeanCapabilitiesResponse(
      decodeBoundedExecutionJson(
        CAPTURED_LEAN_CAPABILITIES_JSON,
        LEAN_EXEC_LIMITS.maxCapabilitiesResponseBytes,
      ),
    );
    expect(caps).toEqual(READY_LEAN_CAPS);

    const modusExpected = {
      language: 'lean' as const,
      hostEpoch: '5203a7593d561cfeae6088ef28b5cdfc',
      requestId: '7eb38299cce17fa968901b55729a3b86',
      notebookId: 'demo',
      notebookRevision: 1,
      cellId: 'cell_1',
      sourceSha256: '9a64c84fb1bad9065ae7880f2ef9923ef337c97aa7cef7eff3306f28045b0e77',
    };

    const active = validateLeanExecutionStatusResponse(
      decodeBoundedExecutionJson(CAPTURED_LEAN_ACTIVE_MODUS_JSON),
      modusExpected,
    );
    expect(active.language).toBe('lean');
    expect(active.state).toBe('awaiting_review');
    expect(active.runtime).toBeNull();
    expect(active.stdout).toBeNull();

    const completed = validateLeanExecutionStatusResponse(
      decodeBoundedExecutionJson(CAPTURED_LEAN_TERMINAL_MODUS_JSON),
      modusExpected,
    );
    expect(completed.state).toBe('completed');
    expect(completed.exit_code).toBe(0);
    expect(completed.duration_ms).toBe(1251);
    expect(completed.cleanup_confirmed).toBe(true);
    expect(completed.pipes_closed).toBe(true);
    expect(completed.runtime).toEqual(LEAN_RUNTIME);
    expect(formatRuntimeIdentity(completed.runtime)).toBe(
      'Lean 4.35.0+eb6cafb7290e8bd5f2937522d8d804f58f02bafc (x86_64-w64-windows-gnu)',
    );
    const modusDiag = parseLeanDiagnostics(
      completed.stdout,
      completed.stderr,
      'theorem modus_ponens (P Q : Prop)\n    (h₁ : P → Q) (h₂ : P) : Q := by\n  exact h₁ h₂',
    );
    expect(modusDiag.items).toHaveLength(0);
    expect(deriveLeanMathematicalOutcome(completed.state, modusDiag)).toBe('accepted');

    const invalidExpected = {
      language: 'lean' as const,
      hostEpoch: '5203a7593d561cfeae6088ef28b5cdfc',
      requestId: '26862c03b473afe305ef5af3d7a16461',
      notebookId: 'demo',
      notebookRevision: 1,
      cellId: 'cell_1',
      sourceSha256: '769d455cb265d441364354ebe5f9c0223883acf656c053f23aa4c4f2b3531604',
    };
    const invalidRes = validateLeanExecutionStatusResponse(
      decodeBoundedExecutionJson(CAPTURED_LEAN_TERMINAL_INVALID_JSON),
      invalidExpected,
    );
    expect(invalidRes.state).toBe('lean_error');
    expect(invalidRes.exit_code).toBe(1);
    const invalidSource = 'example : False := by rfl';
    const invalidDiag = parseLeanDiagnostics(invalidRes.stdout, invalidRes.stderr, invalidSource);
    expect(invalidDiag.errorCount).toBe(1);
    expect(invalidDiag.items[0].severity).toBe('error');
    expect(invalidDiag.items[0].location).toEqual({
      line: 1,
      column: 22,
      endLine: 1,
      endColumn: 25,
    });
    expect(invalidDiag.items[0].message).toContain('Tactic `rfl` failed');
    expect(deriveLeanMathematicalOutcome(invalidRes.state, invalidDiag)).toBe('lean_error');
  });

  it('validates capabilities strictly and rejects python_available, unknown keys, and cross-language states/runtimes', () => {
    expect(
      validateLeanCapabilitiesResponse({
        version: 1,
        host_epoch: SAMPLE_EPOCH,
        lean_available: false,
      }).lean_available,
    ).toBe(false);
    expect(() =>
      validateLeanCapabilitiesResponse({
        version: 1,
        host_epoch: SAMPLE_EPOCH,
        python_available: true,
      }),
    ).toThrow(/missing required field/i);
    expect(() =>
      validateLeanCapabilitiesResponse({
        ...READY_LEAN_CAPS,
        manual_review_required: true,
      }),
    ).toThrow(/unexpected field/i);
    expect(() =>
      validateLeanCapabilitiesResponse({
        ...READY_LEAN_CAPS,
        host_epoch: 'not-32-hex',
      }),
    ).toThrow(/host_epoch/i);

    const expected = {
      language: 'lean' as const,
      hostEpoch: SAMPLE_EPOCH,
      requestId: SAMPLE_REQ_ID,
      notebookId: 'demo',
      notebookRevision: 1,
      cellId: 'cell_1',
      sourceSha256: 'a'.repeat(64),
    };
    const baseTerminal = {
      version: 1,
      host_epoch: SAMPLE_EPOCH,
      request_id: SAMPLE_REQ_ID,
      notebook_id: 'demo',
      notebook_revision: 1,
      cell_id: 'cell_1',
      source_sha256: 'a'.repeat(64),
      state: 'completed',
      reason: 'completed',
      runtime: LEAN_RUNTIME,
      duration_ms: 100,
      exit_code: 0,
      stdout: { encoding: 'utf8', data: '' },
      stderr: { encoding: 'utf8', data: '' },
      cleanup_confirmed: true,
      pipes_closed: true,
    };

    // Cross-language state (`python_error`) rejected on Lean endpoint
    expect(() =>
      validateLeanExecutionStatusResponse(
        { ...baseTerminal, state: 'python_error', reason: 'python_error' },
        expected,
      ),
    ).toThrow(/cross-language/i);

    // Cross-language runtime (`CPython`) rejected on Lean endpoint
    expect(() =>
      validateLeanExecutionStatusResponse(
        {
          ...baseTerminal,
          runtime: {
            arch: 'windows-x86_64',
            build: '20261026',
            implementation: 'CPython',
            version: '3.13.18',
          },
        },
        expected,
      ),
    ).toThrow(/cross-language runtime/i);

    // Review expiry reason description
    expect(describeLeanTerminalReason('cancelled', 'review_expired')).toMatch(/expired/i);
  });

  it('defensively parses Lean --json warnings, validates location bounds, and falls back safely on malformed/non-JSON output', () => {
    const sorrySource = 'theorem s : True := by sorry';
    const sorryParsed = parseLeanDiagnostics(
      { encoding: 'utf8', data: `${CAPTURED_LEAN_SORRY_DIAG_LINE}\n` },
      { encoding: 'utf8', data: '' },
      sorrySource,
    );
    expect(sorryParsed.warningCount).toBe(1);
    expect(sorryParsed.items[0].severity).toBe('warning');
    expect(sorryParsed.items[0].location).toEqual({
      line: 1,
      column: 0,
      endLine: 1,
      endColumn: 7,
    });
    expect(deriveLeanMathematicalOutcome('completed', sorryParsed)).toBe('accepted_with_warnings');

    // Out-of-bounds line/column is flagged safely without throwing
    const oobLine = JSON.stringify({
      severity: 'error',
      data: 'bad location',
      pos: { line: 99, column: 4 },
      endPos: { line: 99, column: 10 },
    });
    const oobParsed = parseLeanDiagnostics(
      { encoding: 'utf8', data: `${oobLine}\n` },
      { encoding: 'utf8', data: '' },
      'example : True := trivial',
    );
    expect(oobParsed.items).toHaveLength(1);
    expect(oobParsed.items[0].location).toBeNull();
    expect(oobParsed.items[0].locationOutOfBounds).toBe(true);

    // Malformed JSON, prototype pollution key, and plain-text lines preserved in raw fallback
    const mixedStdout = [
      'not json at all: raw lean message',
      '{"__proto__":{"polluted":true},"severity":"error","data":"x"}',
      '{"severity":"information","data":"<img src=x onerror=alert(1)>","pos":{"line":1,"column":0}}',
    ].join('\n');
    const mixedParsed = parseLeanDiagnostics(
      { encoding: 'utf8', data: mixedStdout },
      { encoding: 'utf8', data: 'raw stderr line' },
      'example : True := trivial',
    );
    expect(mixedParsed.infoCount).toBe(1);
    expect(mixedParsed.items[0].message).toBe('<img src=x onerror=alert(1)>');
    expect(mixedParsed.unparsedStdoutLines).toHaveLength(2);
    expect(mixedParsed.hasRawFallback).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

    // Unicode (BMP + astral) code-point column bounds: in-bounds vs out-of-bounds
    const unicodeSource = 'theorem modus_ponens (P Q : Prop)\n    (h₁ : P → Q) (h₂ : P) : Q := by\n  def 𝕏 := 1';
    const unicodeDiagLines = [
      JSON.stringify({
        severity: 'warning',
        data: 'in-bounds BMP + astral column',
        pos: { line: 3, column: 6 },
        endPos: { line: 3, column: 12 },
      }),
      JSON.stringify({
        severity: 'error',
        data: 'out-of-bounds astral column',
        pos: { line: 3, column: 13 },
      }),
    ].join('\n');
    const unicodeParsed = parseLeanDiagnostics(
      { encoding: 'utf8', data: unicodeDiagLines },
      { encoding: 'utf8', data: '' },
      unicodeSource,
    );
    expect(unicodeParsed.items).toHaveLength(2);
    expect(unicodeParsed.items[0].location).toEqual({
      line: 3,
      column: 6,
      endLine: 3,
      endColumn: 12,
    });
    expect(unicodeParsed.items[0].locationOutOfBounds).toBe(false);
    expect(unicodeParsed.items[1].location).toBeNull();
    expect(unicodeParsed.items[1].locationOutOfBounds).toBe(true);

    // Hex stream fallback preserved safely
    const hexParsed = parseLeanDiagnostics(
      { encoding: 'hex', data: 'ff00' },
      { encoding: 'utf8', data: '' },
      'example : True := trivial',
    );
    expect(hexParsed.items).toHaveLength(0);
    expect(hexParsed.hasRawFallback).toBe(true);
  });
});

describe('LEAN-EXEC-01B authenticated transport & shared Python/Lean admission', () => {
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
      agent_version: '0.2.0',
      session_id: SAMPLE_SESSION,
      lifecycle: 'running',
      capabilities: ['probe', 'status'],
    };
    fetcher
      .mockResolvedValueOnce(
        makeJsonResponse({ version: 1, request_id: SAMPLE_REQ_ID, expires_in_ms: 60000 }),
      )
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

  it('reuses closure-scoped capability for Lean endpoints, keeps diagnostic validateStatus strict, and enforces 819,200-B cap', async () => {
    expect(() =>
      validateStatus({
        protocol_version: 1,
        agent_version: '0.2.0',
        session_id: SAMPLE_SESSION,
        lifecycle: 'running',
        capabilities: ['probe', 'status', 'lean_exec'],
      }),
    ).toThrow();

    const transport = await pairSession();
    expect(JSON.stringify(transport)).not.toContain(SAMPLE_CAPABILITY);

    // Ordinary diagnostic host returns 400 {"version":1,"code":"invalid_request"} -> diagnostic_only
    fetcher.mockResolvedValueOnce(makeJsonResponse({ version: 1, code: 'invalid_request' }, 400));
    await expect(fetchLeanCapabilities(transport)).rejects.toMatchObject({
      kind: 'diagnostic_only',
    });

    // Captured Lean capabilities -> prepare (202) -> cancel (200) -> terminal status (200)
    fetcher.mockResolvedValueOnce(makeJsonResponse(CAPTURED_LEAN_CAPABILITIES_JSON, 200));
    const caps = await fetchLeanCapabilities(transport);
    expect(caps).toEqual(READY_LEAN_CAPS);

    const src = 'example : 1 + 1 = 2 := by rfl';
    const { sha256 } = await computeLeanSourceSha256Hex(src);
    const corr = {
      language: 'lean' as const,
      hostEpoch: SAMPLE_EPOCH,
      requestId: SAMPLE_REQ_ID,
      notebookId: 'demo',
      notebookRevision: 1,
      cellId: 'cell_1',
      sourceSha256: sha256,
    };

    fetcher.mockResolvedValueOnce(
      makeJsonResponse(
        {
          version: 1,
          host_epoch: SAMPLE_EPOCH,
          request_id: SAMPLE_REQ_ID,
          notebook_id: 'demo',
          notebook_revision: 1,
          cell_id: 'cell_1',
          source_sha256: sha256,
          state: 'awaiting_review',
        },
        202,
      ),
    );
    const prep = await prepareLeanExecution(transport, {
      version: LEAN_EXEC_PROTOCOL_VERSION,
      host_epoch: SAMPLE_EPOCH,
      request_id: SAMPLE_REQ_ID,
      notebook_id: 'demo',
      notebook_revision: 1,
      cell_id: 'cell_1',
      source: src,
      source_sha256: sha256,
    });
    expect(prep.state).toBe('awaiting_review');

    const prepCall = fetcher.mock.calls.at(-1)!;
    expect(prepCall[0]).toBe('/host/execution/lean/prepare');
    expect((prepCall[1]?.headers as Record<string, string>)['X-Session-Capability']).toBe(
      SAMPLE_CAPABILITY,
    );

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
    expect((await cancelLeanExecution(transport, corr)).state).toBe('cancel_requested');

    // Oversized > 819,200 B response rejected
    fetcher.mockResolvedValueOnce(makeJsonResponse(' '.repeat(819_201), 200));
    await expect(pollLeanExecutionStatus(transport, corr)).rejects.toBeInstanceOf(
      PythonExecutionClientError,
    );

    // Disconnect invalidates Lean transport immediately
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client.disconnect();
    await expect(fetchLeanCapabilities(transport)).rejects.toMatchObject({
      kind: 'unauthenticated',
    });
  });

  it('enforces shared Python/Lean admission guards and Lean stale-result detection', () => {
    const draft = createMultiCellNotebookDraft({ id: 'nb_shared', title: 'Shared Admission' });
    const py = createPythonCell({ id: 'cell_py', source: 'print(1)', order: 0 });
    const lean = createLeanCell({ id: 'cell_lean', source: 'example : True := trivial', order: 1 });
    if (!py.ok || !lean.ok) throw new Error('expected valid cells');
    const nb: NotebookV3 = { ...draft, revision: 2, cells: [py.value, lean.value], edges: [] };

    const leanHost: LeanHostCapabilityStatus = { kind: 'ready', capabilities: READY_LEAN_CAPS };
    const pyHost: HostCapabilityStatus = {
      kind: 'ready',
      capabilities: { version: 1, host_epoch: SAMPLE_EPOCH, python_available: true },
    };

    // Active Python slot blocks Lean Check Proof with truthful cross-language message
    const leanBlockedByPy = evaluateLeanCellEligibility({
      hostStatus: leanHost,
      activeRunKey: 'nb_shared:cell_py',
      activeRunLanguage: 'python',
      notebook: nb,
      dirty: false,
      hasUnsavedWork: false,
      cloudLink: null,
      cellId: 'cell_lean',
      incomingDataEdgeIds: [],
    });
    expect(leanBlockedByPy.eligible).toBe(false);
    if (!leanBlockedByPy.eligible) {
      expect(leanBlockedByPy.code).toBe('run_already_active');
      expect(leanBlockedByPy.reason).toMatch(/Python/i);
    }

    // Active Lean slot blocks Python Run with truthful cross-language message
    const pyBlockedByLean = evaluatePythonCellEligibility({
      hostStatus: pyHost,
      activeRunKey: 'nb_shared:cell_lean',
      activeRunLanguage: 'lean',
      notebook: nb,
      dirty: false,
      hasUnsavedWork: false,
      cloudLink: null,
      cellId: 'cell_py',
      incomingDataEdgeIds: [],
    });
    expect(pyBlockedByLean.eligible).toBe(false);
    if (!pyBlockedByLean.eligible) {
      expect(pyBlockedByLean.code).toBe('run_already_active');
      expect(pyBlockedByLean.reason).toMatch(/Lean/i);
    }

    // Incoming data edge blocks Lean Check Proof
    const depBlocked = evaluateLeanCellEligibility({
      hostStatus: leanHost,
      activeRunKey: null,
      notebook: nb,
      dirty: false,
      hasUnsavedWork: false,
      cloudLink: null,
      cellId: 'cell_lean',
      incomingDataEdgeIds: ['edge_py_to_lean'],
    });
    expect(depBlocked.eligible).toBe(false);
    if (!depBlocked.eligible) expect(depBlocked.code).toBe('has_incoming_data_dependencies');

    // Stale-result evaluation detects source edit, epoch change, revision change, and edge change
    const snap: SubmittedLeanSnapshot = {
      language: 'lean',
      hostEpoch: SAMPLE_EPOCH,
      requestId: SAMPLE_REQ_ID,
      sessionId: SAMPLE_SESSION,
      notebookId: 'nb_shared',
      notebookRevision: 2,
      cellId: 'cell_lean',
      source: 'example : True := trivial',
      sourceSha256: 'a'.repeat(64),
      incomingDataEdgeIds: [],
      submittedAtIso: '2026-11-25T10:00:00.000Z',
    };
    expect(
      evaluateLeanResultStaleness({
        submitted: snap,
        currentHostEpoch: SAMPLE_EPOCH,
        currentNotebookId: 'nb_shared',
        currentNotebookRevision: 2,
        currentCellExists: true,
        currentCellSource: 'example : True := trivial',
        currentIncomingDataEdgeIds: [],
      }),
    ).toHaveLength(0);

    const staleReasons = evaluateLeanResultStaleness({
      submitted: snap,
      currentHostEpoch: '9'.repeat(32),
      currentNotebookId: 'nb_shared',
      currentNotebookRevision: 3,
      currentCellExists: true,
      currentCellSource: 'example : True := by sorry',
      currentIncomingDataEdgeIds: ['edge_1'],
    });
    expect(staleReasons.length).toBeGreaterThanOrEqual(4);
  });
});
