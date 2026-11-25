/**
 * LEAN-EXEC-01B — Typed Protocol v1 Client, Strict Validators & Defensive Lean Diagnostics Parser.
 *
 * Implements the Human-Approved Shared Integration Contract (LEAN-EXEC-01 / Protocol v1):
 *   - POST /host/execution/lean/capabilities
 *   - POST /host/execution/lean/prepare
 *   - POST /host/execution/lean/status
 *   - POST /host/execution/lean/cancel
 *
 * Security & mathematical honesty invariants:
 * - Reuses the existing closure-scoped `AuthorizedExecutionTransport` (no second connection).
 * - Never exposes raw session capability secrets to React state or presentation components.
 * - Never sends Lean source to cloud APIs or remote endpoints.
 * - Rejects cross-language states (e.g., `python_error` on Lean routes), unknown fields,
 *   duplicate JSON keys, prototype-pollution keys, lone UTF-16 surrogates, sources > 8,192 B,
 *   streams > 65,536 raw bytes, responses > 819,200 B, and mismatched correlation metadata.
 * - Treats Lean `--json` diagnostics, locations, stdout, and stderr as untrusted plain text;
 *   validates line/column bounds against the submitted source; falls back safely to raw text
 *   for unknown formats; never claims exit code 0 is a certified theorem proof or axiom audit.
 */

import type { AuthorizedExecutionTransport } from './agentClient';
import {
  PYTHON_EXEC_LIMITS,
  PYTHON_EXEC_PROTOCOL_VERSION,
  PythonExecutionClientError,
  assertExactOrSubsetKeys,
  assertJsonContentType,
  assertRecord,
  computePythonSourceSha256Hex,
  decodeBoundedExecutionJson,
  formatConciseRuntimeIdentity,
  formatRuntimeIdentity,
  generateExecutionRequestId,
  hasInvalidUnicodeScalar,
  isActiveExecutionState,
  mapTransportError,
  parseRemoteError,
  validateAndEncodePythonSource,
  validateOutputStream,
  validateRuntimeIdentity,
  type ActiveExecutionState,
  type ExecutionCorrelationExpectation,
  type ExecutionOutputStream,
  type ValidatedRuntimeIdentity,
} from './pythonExecutionClient';

export const LEAN_EXEC_PROTOCOL_VERSION = PYTHON_EXEC_PROTOCOL_VERSION;
export const LEAN_EXEC_LIMITS = Object.freeze({
  ...PYTHON_EXEC_LIMITS,
  maxParsedDiagnostics: 256,
  maxDiagnosticMessageChars: 16_384,
});

export type LeanTerminalExecutionState =
  | 'completed'
  | 'lean_error'
  | 'denied'
  | 'cancelled'
  | 'timed_out'
  | 'output_limit'
  | 'resource_limit'
  | 'failed';

export type LeanProtocolExecutionState = ActiveExecutionState | LeanTerminalExecutionState;

const LEAN_TERMINAL_STATES: ReadonlySet<string> = new Set<LeanTerminalExecutionState>([
  'completed',
  'lean_error',
  'denied',
  'cancelled',
  'timed_out',
  'output_limit',
  'resource_limit',
  'failed',
]);

export function isLeanTerminalExecutionState(
  state: string,
): state is LeanTerminalExecutionState {
  return LEAN_TERMINAL_STATES.has(state);
}

export interface LeanCapabilitiesResponse {
  readonly version: typeof LEAN_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly lean_available: boolean;
}

export interface LeanPrepareRequestPayload {
  readonly version: typeof LEAN_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly request_id: string;
  readonly notebook_id: string;
  readonly notebook_revision: number;
  readonly cell_id: string;
  readonly source: string;
  readonly source_sha256: string;
}

export interface LeanStatusRequestPayload {
  readonly version: typeof LEAN_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly request_id: string;
}

export interface LeanExecutionStatusResponse {
  readonly language: 'lean';
  readonly version: typeof LEAN_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly request_id: string;
  readonly notebook_id: string;
  readonly notebook_revision: number;
  readonly cell_id: string;
  readonly source_sha256: string;
  readonly state: LeanProtocolExecutionState;
  readonly reason: string | null;
  readonly runtime: ValidatedRuntimeIdentity | null;
  readonly duration_ms: number | null;
  readonly exit_code: number | null;
  readonly stdout: ExecutionOutputStream | null;
  readonly stderr: ExecutionOutputStream | null;
  readonly cleanup_confirmed: boolean | null;
  readonly pipes_closed: boolean | null;
}

export interface LeanCorrelationExpectation extends ExecutionCorrelationExpectation {
  readonly language: 'lean';
}

export type LeanDiagnosticSeverity = 'error' | 'warning' | 'information';

export interface LeanSourceLocation {
  /** 1-based line number validated within submitted source bounds. */
  readonly line: number;
  /** 0-based column number validated within that line's bounds. */
  readonly column: number;
  readonly endLine: number | null;
  readonly endColumn: number | null;
}

export interface ParsedLeanDiagnostic {
  readonly severity: LeanDiagnosticSeverity;
  readonly message: string;
  readonly caption: string | null;
  readonly location: LeanSourceLocation | null;
  readonly locationOutOfBounds: boolean;
}

export interface ParsedLeanDiagnosticsResult {
  readonly items: readonly ParsedLeanDiagnostic[];
  readonly errorCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly unparsedStdoutLines: readonly string[];
  readonly truncatedCount: number;
  readonly hasRawFallback: boolean;
}

export type LeanMathematicalOutcome = 'accepted' | 'accepted_with_warnings' | 'lean_error';

const HEX_32 = /^[a-f0-9]{32}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_UNSIGNED_EXIT_CODE = 0xffffffff;
const UTF8_ENCODER = new TextEncoder();

export const validateAndEncodeLeanSource = validateAndEncodePythonSource;
export const computeLeanSourceSha256Hex = computePythonSourceSha256Hex;
export {
  formatConciseRuntimeIdentity,
  formatRuntimeIdentity,
  generateExecutionRequestId,
  hasInvalidUnicodeScalar,
};

const LEAN_ACTIVE_RECORD_KEYS = [
  'version',
  'host_epoch',
  'request_id',
  'notebook_id',
  'notebook_revision',
  'cell_id',
  'source_sha256',
  'state',
] as const;

const LEAN_TERMINAL_RECORD_KEYS = [
  ...LEAN_ACTIVE_RECORD_KEYS,
  'reason',
  'runtime',
  'duration_ms',
  'exit_code',
  'stdout',
  'stderr',
  'cleanup_confirmed',
  'pipes_closed',
] as const;

/** Translates a native Lean terminal state + reason into an honest user-facing explanation. */
export function describeLeanTerminalReason(
  state: LeanTerminalExecutionState,
  reason: string | null,
): string | null {
  if (state === 'cancelled' && reason === 'review_expired') {
    return 'Native approval expired after 60 seconds without confirmation. No Lean process was started.';
  }
  if (state === 'denied' || reason === 'not_approved') {
    return 'Lean checking was declined in the native Windows review window. No Lean process was started.';
  }
  if (state === 'timed_out' || reason === 'timed_out') {
    return 'Lean checking reached the native wall-clock execution limit and was terminated.';
  }
  if (state === 'output_limit' || reason === 'output_limit') {
    return 'Lean output exceeded the 65,536-byte per-stream capture ceiling and checking was stopped.';
  }
  if (state === 'resource_limit' || reason === 'cpu_limit') {
    return 'Lean checking exceeded the native Windows job resource quota and was terminated.';
  }
  if (state === 'failed') {
    if (reason === 'staging_cleanup_failed') {
      return 'Staging directory cleanup failed; the host has quarantined further runs until restarted.';
    }
    if (reason === 'cleanup_unconfirmed') {
      return 'Process cleanup could not be confirmed; the host has quarantined further runs until restarted.';
    }
    if (reason === 'stage_failed') {
      return 'Native host could not stage the immutable Lean source snapshot.';
    }
    return reason
      ? `Native Lean check failed (${reason}).`
      : 'Native Lean check failed before completing cleanly.';
  }
  if (state === 'cancelled') {
    return 'Cancellation confirmed by the native Windows host.';
  }
  return null;
}

/**
 * Validates `/host/execution/lean/capabilities` strictly against LEAN-EXEC-01 / Protocol v1:
 * exact 3 keys `{ version: 1, host_epoch (32 lowercase hex), lean_available: boolean }`.
 */
export function validateLeanCapabilitiesResponse(raw: unknown): LeanCapabilitiesResponse {
  const obj = assertRecord(raw, 'Lean capabilities response');
  assertExactOrSubsetKeys(
    obj,
    ['version', 'host_epoch', 'lean_available'],
    [],
    'Lean capabilities response',
  );

  if (obj.version !== LEAN_EXEC_PROTOCOL_VERSION) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Unsupported Lean execution protocol version '${String(obj.version)}'.`,
    );
  }
  if (typeof obj.host_epoch !== 'string' || !HEX_32.test(obj.host_epoch)) {
    throw new PythonExecutionClientError(
      'protocol_error',
      'Invalid host_epoch in Lean capabilities response (expected 32 lowercase hex characters).',
    );
  }
  if (typeof obj.lean_available !== 'boolean') {
    throw new PythonExecutionClientError('protocol_error', 'Invalid lean_available flag.');
  }

  return Object.freeze({
    version: LEAN_EXEC_PROTOCOL_VERSION,
    host_epoch: obj.host_epoch,
    lean_available: obj.lean_available,
  });
}

/**
 * Validates `/host/execution/lean/prepare`, `/status`, or `/cancel` responses against
 * LEAN-EXEC-01 / Protocol v1 and enforces exact correlation + language safety.
 */
export function validateLeanExecutionStatusResponse(
  raw: unknown,
  expected: LeanCorrelationExpectation,
): LeanExecutionStatusResponse {
  if (expected.language !== 'lean') {
    throw new PythonExecutionClientError(
      'mismatch',
      'Cross-language correlation mismatch: expected a Lean execution request.',
    );
  }

  const obj = assertRecord(raw, 'Lean execution status response');

  if (
    typeof obj.state !== 'string' ||
    (!isActiveExecutionState(obj.state) && !isLeanTerminalExecutionState(obj.state))
  ) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Unknown or cross-language Lean lifecycle state '${String(obj.state)}'.`,
    );
  }

  const terminal = isLeanTerminalExecutionState(obj.state);
  assertExactOrSubsetKeys(
    obj,
    terminal ? LEAN_TERMINAL_RECORD_KEYS : LEAN_ACTIVE_RECORD_KEYS,
    [],
    terminal ? 'Terminal Lean status response' : 'Active Lean status response',
  );

  if (obj.version !== LEAN_EXEC_PROTOCOL_VERSION) {
    throw new PythonExecutionClientError('protocol_error', 'Unsupported Lean status protocol version.');
  }
  if (typeof obj.host_epoch !== 'string' || !HEX_32.test(obj.host_epoch)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid host_epoch in Lean response.');
  }
  if (typeof obj.request_id !== 'string' || !HEX_32.test(obj.request_id)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid request_id in Lean response.');
  }
  if (typeof obj.notebook_id !== 'string' || !IDENTIFIER_PATTERN.test(obj.notebook_id)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid notebook_id in Lean response.');
  }
  if (
    typeof obj.notebook_revision !== 'number' ||
    !Number.isSafeInteger(obj.notebook_revision) ||
    obj.notebook_revision < 1 ||
    obj.notebook_revision > LEAN_EXEC_LIMITS.maxNotebookRevision
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid notebook_revision in Lean response.');
  }
  if (typeof obj.cell_id !== 'string' || !IDENTIFIER_PATTERN.test(obj.cell_id)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid cell_id in Lean response.');
  }
  if (typeof obj.source_sha256 !== 'string' || !HEX_64.test(obj.source_sha256)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid source_sha256 in Lean response.');
  }

  // Exact correlation checks — reject foreign epochs, requests, notebooks, cells, revisions, or digests.
  if (
    obj.host_epoch !== expected.hostEpoch ||
    obj.request_id !== expected.requestId ||
    obj.notebook_id !== expected.notebookId ||
    obj.notebook_revision !== expected.notebookRevision ||
    obj.cell_id !== expected.cellId ||
    obj.source_sha256 !== expected.sourceSha256
  ) {
    throw new PythonExecutionClientError(
      'mismatch',
      'Host Lean response did not match the submitted request correlation (epoch, request ID, notebook, cell, revision, or source SHA-256).',
    );
  }

  if (!terminal) {
    return Object.freeze({
      language: 'lean' as const,
      version: LEAN_EXEC_PROTOCOL_VERSION,
      host_epoch: obj.host_epoch,
      request_id: obj.request_id,
      notebook_id: obj.notebook_id,
      notebook_revision: obj.notebook_revision,
      cell_id: obj.cell_id,
      source_sha256: obj.source_sha256,
      state: obj.state,
      reason: null,
      runtime: null,
      duration_ms: null,
      exit_code: null,
      stdout: null,
      stderr: null,
      cleanup_confirmed: null,
      pipes_closed: null,
    });
  }

  if (
    typeof obj.reason !== 'string' ||
    obj.reason.length === 0 ||
    obj.reason.length > LEAN_EXEC_LIMITS.maxReasonLength
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid reason in terminal Lean response.');
  }

  const runtime = validateRuntimeIdentity(obj.runtime);
  if (runtime !== null && runtime.implementation.toLowerCase().includes('python')) {
    throw new PythonExecutionClientError(
      'mismatch',
      'Cross-language runtime mismatch: Python runtime returned on a Lean endpoint.',
    );
  }

  if (
    typeof obj.duration_ms !== 'number' ||
    !Number.isSafeInteger(obj.duration_ms) ||
    obj.duration_ms < 0
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid duration_ms in terminal Lean response.');
  }

  const exitCode =
    obj.exit_code === null
      ? null
      : typeof obj.exit_code === 'number' &&
          Number.isSafeInteger(obj.exit_code) &&
          obj.exit_code >= 0 &&
          obj.exit_code <= MAX_UNSIGNED_EXIT_CODE
        ? obj.exit_code
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid exit_code in terminal Lean response.');
          })();

  const stdout = validateOutputStream(obj.stdout, 'stdout');
  const stderr = validateOutputStream(obj.stderr, 'stderr');

  const cleanupConfirmed =
    obj.cleanup_confirmed === null
      ? null
      : typeof obj.cleanup_confirmed === 'boolean'
        ? obj.cleanup_confirmed
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid cleanup_confirmed flag.');
          })();

  const pipesClosed =
    obj.pipes_closed === null
      ? null
      : typeof obj.pipes_closed === 'boolean'
        ? obj.pipes_closed
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid pipes_closed flag.');
          })();

  return Object.freeze({
    language: 'lean' as const,
    version: LEAN_EXEC_PROTOCOL_VERSION,
    host_epoch: obj.host_epoch,
    request_id: obj.request_id,
    notebook_id: obj.notebook_id,
    notebook_revision: obj.notebook_revision,
    cell_id: obj.cell_id,
    source_sha256: obj.source_sha256,
    state: obj.state,
    reason: obj.reason,
    runtime,
    duration_ms: obj.duration_ms,
    exit_code: exitCode,
    stdout,
    stderr,
    cleanup_confirmed: cleanupConfirmed,
    pipes_closed: pipesClosed,
  });
}

function parseBoundedPos(
  raw: unknown,
  sourceLines: readonly string[],
): { readonly valid: boolean; readonly line: number; readonly column: number } | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, line: 0, column: 0 };
  }
  const rec = raw as Record<string, unknown>;
  const line = rec.line;
  const column = rec.column;
  if (
    typeof line !== 'number' ||
    typeof column !== 'number' ||
    !Number.isSafeInteger(line) ||
    !Number.isSafeInteger(column) ||
    line < 1 ||
    column < 0
  ) {
    return { valid: false, line: 0, column: 0 };
  }
  if (line > sourceLines.length) {
    return { valid: false, line, column };
  }
  const lineText = sourceLines[line - 1] ?? '';
  const lineCodePoints = Array.from(lineText).length;
  if (column > lineCodePoints) {
    return { valid: false, line, column };
  }
  return { valid: true, line, column };
}

/**
 * Defensively parses untrusted Lean 4 `--json` JSONL diagnostic lines from stdout,
 * validating severity, message text, and line/column bounds against the submitted source.
 * Never throws on malformed or non-JSON streams — always preserves raw text safely.
 */
export function parseLeanDiagnostics(
  stdout: ExecutionOutputStream | null,
  stderr: ExecutionOutputStream | null,
  source: string,
): ParsedLeanDiagnosticsResult {
  const sourceLines = source.split(/\r\n|\n|\r/);
  const items: ParsedLeanDiagnostic[] = [];
  const unparsedStdoutLines: string[] = [];
  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  let truncatedCount = 0;

  if (stdout && stdout.encoding === 'utf8' && stdout.data.length > 0) {
    const rawLines = stdout.data.split(/\r\n|\n|\r/);
    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0) continue;

      let parsedLine: unknown;
      try {
        parsedLine = decodeBoundedExecutionJson(trimmed, LEAN_EXEC_LIMITS.maxStreamRawBytes);
      } catch {
        unparsedStdoutLines.push(rawLine);
        continue;
      }

      if (!parsedLine || typeof parsedLine !== 'object' || Array.isArray(parsedLine)) {
        unparsedStdoutLines.push(rawLine);
        continue;
      }

      const rec = parsedLine as Record<string, unknown>;
      const severity = rec.severity;
      const data = rec.data;
      if (
        (severity !== 'error' && severity !== 'warning' && severity !== 'information') ||
        typeof data !== 'string'
      ) {
        unparsedStdoutLines.push(rawLine);
        continue;
      }
      if (rec.isSilent === true) {
        continue;
      }

      if (items.length >= LEAN_EXEC_LIMITS.maxParsedDiagnostics) {
        truncatedCount += 1;
        continue;
      }

      const startPos = parseBoundedPos(rec.pos, sourceLines);
      const endPos = parseBoundedPos(rec.endPos, sourceLines);
      const locationOutOfBounds =
        (startPos !== null && !startPos.valid) || (endPos !== null && !endPos.valid);
      const location: LeanSourceLocation | null =
        startPos && startPos.valid
          ? Object.freeze({
              line: startPos.line,
              column: startPos.column,
              endLine: endPos && endPos.valid ? endPos.line : null,
              endColumn: endPos && endPos.valid ? endPos.column : null,
            })
          : null;

      const caption =
        typeof rec.caption === 'string' && rec.caption.trim().length > 0
          ? rec.caption.slice(0, 256)
          : null;
      const message =
        data.length > LEAN_EXEC_LIMITS.maxDiagnosticMessageChars
          ? `${data.slice(0, LEAN_EXEC_LIMITS.maxDiagnosticMessageChars)}\n… (diagnostic truncated)`
          : data;

      if (severity === 'error') errorCount += 1;
      else if (severity === 'warning') warningCount += 1;
      else infoCount += 1;

      items.push(
        Object.freeze({
          severity,
          message,
          caption,
          location,
          locationOutOfBounds,
        }),
      );
    }
  }

  const hasHexStream = stdout?.encoding === 'hex' || stderr?.encoding === 'hex';
  const hasStderrContent = Boolean(stderr && stderr.data.length > 0);
  const hasRawFallback = hasHexStream || hasStderrContent || unparsedStdoutLines.length > 0;

  return Object.freeze({
    items: Object.freeze(items),
    errorCount,
    warningCount,
    infoCount,
    unparsedStdoutLines: Object.freeze(unparsedStdoutLines),
    truncatedCount,
    hasRawFallback,
  });
}

/**
 * Derives the honest mathematical outcome label from a terminal Lean check.
 * Never claims certified theorem validity or axiom freedom based on exit code 0.
 */
export function deriveLeanMathematicalOutcome(
  state: LeanProtocolExecutionState,
  diagnostics: ParsedLeanDiagnosticsResult | null,
): LeanMathematicalOutcome | null {
  if (state === 'lean_error') return 'lean_error';
  if (state !== 'completed') return null;
  if (diagnostics && (diagnostics.warningCount > 0 || diagnostics.errorCount > 0)) {
    return 'accepted_with_warnings';
  }
  return 'accepted';
}

/** Queries `/host/execution/lean/capabilities` on the authenticated same-origin local host. */
export async function fetchLeanCapabilities(
  transport: AuthorizedExecutionTransport,
  signal?: AbortSignal,
): Promise<LeanCapabilitiesResponse> {
  try {
    const res = await transport.post(
      '/host/execution/lean/capabilities',
      JSON.stringify({ version: LEAN_EXEC_PROTOCOL_VERSION }),
      { signal, maxResponseBytes: LEAN_EXEC_LIMITS.maxCapabilitiesResponseBytes },
    );
    if (res.status !== 200) {
      throw parseRemoteError(res.status, res.text, res.contentType, 'capabilities');
    }
    assertJsonContentType(res.contentType);
    const decoded = decodeBoundedExecutionJson(
      res.text,
      LEAN_EXEC_LIMITS.maxCapabilitiesResponseBytes,
    );
    return validateLeanCapabilitiesResponse(decoded);
  } catch (err) {
    throw mapTransportError(err);
  }
}

/** Submits an immutable Lean 4 source snapshot for native manual review via `/lean/prepare`. */
export async function prepareLeanExecution(
  transport: AuthorizedExecutionTransport,
  payload: LeanPrepareRequestPayload,
  signal?: AbortSignal,
): Promise<LeanExecutionStatusResponse> {
  const checked = validateAndEncodeLeanSource(payload.source);
  if (!checked.ok) {
    throw new PythonExecutionClientError('invalid_source', checked.message);
  }
  if (!HEX_32.test(payload.request_id) || !HEX_64.test(payload.source_sha256)) {
    throw new PythonExecutionClientError('invalid_source', 'Invalid request ID or SHA-256 digest.');
  }
  if (!HEX_32.test(payload.host_epoch)) {
    throw new PythonExecutionClientError('invalid_source', 'Invalid host epoch.');
  }
  if (
    !Number.isSafeInteger(payload.notebook_revision) ||
    payload.notebook_revision < 1 ||
    payload.notebook_revision > LEAN_EXEC_LIMITS.maxNotebookRevision
  ) {
    throw new PythonExecutionClientError('invalid_source', 'Invalid notebook revision.');
  }

  const serialized = JSON.stringify(payload);
  if (UTF8_ENCODER.encode(serialized).byteLength > LEAN_EXEC_LIMITS.maxPrepareBodyBytes) {
    throw new PythonExecutionClientError(
      'invalid_source',
      `Serialized Lean prepare payload exceeds the ${LEAN_EXEC_LIMITS.maxPrepareBodyBytes.toLocaleString()}-byte host limit.`,
    );
  }

  try {
    const res = await transport.post('/host/execution/lean/prepare', serialized, {
      signal,
      maxResponseBytes: LEAN_EXEC_LIMITS.maxStatusResponseBytes,
    });
    if (res.status !== 202) {
      throw parseRemoteError(res.status, res.text, res.contentType, 'prepare');
    }
    assertJsonContentType(res.contentType);
    const decoded = decodeBoundedExecutionJson(
      res.text,
      LEAN_EXEC_LIMITS.maxStatusResponseBytes,
    );
    return validateLeanExecutionStatusResponse(decoded, {
      language: 'lean',
      hostEpoch: payload.host_epoch,
      requestId: payload.request_id,
      notebookId: payload.notebook_id,
      notebookRevision: payload.notebook_revision,
      cellId: payload.cell_id,
      sourceSha256: payload.source_sha256,
    });
  } catch (err) {
    throw mapTransportError(err);
  }
}

/** Polls `/host/execution/lean/status` for the active request and verifies strict correlation. */
export async function pollLeanExecutionStatus(
  transport: AuthorizedExecutionTransport,
  expected: LeanCorrelationExpectation,
  signal?: AbortSignal,
): Promise<LeanExecutionStatusResponse> {
  const payload: LeanStatusRequestPayload = {
    version: LEAN_EXEC_PROTOCOL_VERSION,
    host_epoch: expected.hostEpoch,
    request_id: expected.requestId,
  };
  try {
    const res = await transport.post('/host/execution/lean/status', JSON.stringify(payload), {
      signal,
      maxResponseBytes: LEAN_EXEC_LIMITS.maxStatusResponseBytes,
    });
    if (res.status !== 200) {
      throw parseRemoteError(res.status, res.text, res.contentType, 'status');
    }
    assertJsonContentType(res.contentType);
    const decoded = decodeBoundedExecutionJson(
      res.text,
      LEAN_EXEC_LIMITS.maxStatusResponseBytes,
    );
    return validateLeanExecutionStatusResponse(decoded, expected);
  } catch (err) {
    throw mapTransportError(err);
  }
}

/** Requests idempotent cancellation via `/host/execution/lean/cancel` and validates correlation. */
export async function cancelLeanExecution(
  transport: AuthorizedExecutionTransport,
  expected: LeanCorrelationExpectation,
  signal?: AbortSignal,
): Promise<LeanExecutionStatusResponse> {
  const payload: LeanStatusRequestPayload = {
    version: LEAN_EXEC_PROTOCOL_VERSION,
    host_epoch: expected.hostEpoch,
    request_id: expected.requestId,
  };
  try {
    const res = await transport.post('/host/execution/lean/cancel', JSON.stringify(payload), {
      signal,
      maxResponseBytes: LEAN_EXEC_LIMITS.maxStatusResponseBytes,
    });
    if (res.status !== 200) {
      throw parseRemoteError(res.status, res.text, res.contentType, 'cancel');
    }
    assertJsonContentType(res.contentType);
    const decoded = decodeBoundedExecutionJson(
      res.text,
      LEAN_EXEC_LIMITS.maxStatusResponseBytes,
    );
    return validateLeanExecutionStatusResponse(decoded, expected);
  } catch (err) {
    throw mapTransportError(err);
  }
}
