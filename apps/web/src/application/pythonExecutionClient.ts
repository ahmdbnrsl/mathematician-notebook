/**
 * PYTHON-EXEC-02B — Typed Protocol v1 Client & Strict Validators for Opt-In Local Python Execution.
 *
 * Implements the Shared Integration Contract (PYTHON-EXEC-02 / Protocol v1):
 *   - POST /host/execution/capabilities
 *   - POST /host/execution/python/prepare
 *   - POST /host/execution/python/status
 *   - POST /host/execution/python/cancel
 *
 * Security & correctness invariants:
 * - Same-origin authenticated transport ONLY (via closure-scoped AuthorizedExecutionTransport).
 * - Never exposes raw session capability secrets to React state or presentation components.
 * - Never sends Python source to cloud APIs or remote endpoints.
 * - Rejects lone UTF-16 surrogates, sources > 8,192 UTF-8 bytes, duplicate JSON keys,
 *   prototype-pollution keys, oversized responses, foreign host epochs, mismatched request IDs,
 *   mismatched notebook/cell IDs, and mismatched source SHA-256 digests.
 * - Does not widen diagnostic `/probe` validation (`agentClient.ts:validateStatus`).
 */

import {
  ExecutionTransportError,
  type AuthorizedExecutionTransport,
} from './agentClient';

export const PYTHON_EXEC_PROTOCOL_VERSION = 1 as const;

export const PYTHON_EXEC_LIMITS = Object.freeze({
  maxSourceUtf8Bytes: 8_192,
  maxPrepareBodyBytes: 50_176,
  maxControlBodyBytes: 1_024,
  maxStreamRawBytes: 65_536,
  maxStreamHexChars: 131_072,
  maxCapabilitiesResponseBytes: 4_096,
  maxErrorResponseBytes: 4_096,
  maxStatusResponseBytes: 819_200,
  maxJsonDepth: 6,
  maxRuntimeFieldLength: 128,
  maxReasonLength: 128,
  maxIdentifierLength: 128,
  maxNotebookRevision: 9_007_199_254_740_991,
  pollIntervalMs: 350,
  maxPollDurationMs: 120_000,
  maxConsecutivePollErrors: 3,
});

export type ActiveExecutionState = 'awaiting_review' | 'running' | 'cancel_requested';

export type TerminalExecutionState =
  | 'completed'
  | 'python_error'
  | 'denied'
  | 'cancelled'
  | 'timed_out'
  | 'output_limit'
  | 'resource_limit'
  | 'failed';

export type ProtocolExecutionState = ActiveExecutionState | TerminalExecutionState;

const ACTIVE_STATES: ReadonlySet<string> = new Set<ActiveExecutionState>([
  'awaiting_review',
  'running',
  'cancel_requested',
]);

const TERMINAL_STATES: ReadonlySet<string> = new Set<TerminalExecutionState>([
  'completed',
  'python_error',
  'denied',
  'cancelled',
  'timed_out',
  'output_limit',
  'resource_limit',
  'failed',
]);

export function isActiveExecutionState(state: string): state is ActiveExecutionState {
  return ACTIVE_STATES.has(state);
}

export function isTerminalExecutionState(state: string): state is TerminalExecutionState {
  return TERMINAL_STATES.has(state);
}

export interface ExecutionOutputStream {
  readonly encoding: 'utf8' | 'hex';
  readonly data: string;
}

export interface ValidatedRuntimeIdentity {
  readonly arch: string;
  readonly build: string;
  readonly implementation: string;
  readonly version: string;
}

/** Formats a validated native runtime identity object for human display. */
export function formatRuntimeIdentity(runtime: ValidatedRuntimeIdentity | null): string | null {
  if (!runtime) return null;
  return `${runtime.implementation} ${runtime.version}+${runtime.build} (${runtime.arch})`;
}

export interface HostExecutionCapabilities {
  readonly version: typeof PYTHON_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly python_available: boolean;
}

export interface PythonPrepareRequestPayload {
  readonly version: typeof PYTHON_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly request_id: string;
  readonly notebook_id: string;
  readonly notebook_revision: number;
  readonly cell_id: string;
  readonly source: string;
  readonly source_sha256: string;
}

export interface PythonStatusRequestPayload {
  readonly version: typeof PYTHON_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly request_id: string;
}

export interface PythonExecutionStatusResponse {
  readonly version: typeof PYTHON_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly request_id: string;
  readonly notebook_id: string;
  readonly notebook_revision: number;
  readonly cell_id: string;
  readonly source_sha256: string;
  readonly state: ProtocolExecutionState;
  readonly reason: string | null;
  readonly runtime: ValidatedRuntimeIdentity | null;
  readonly duration_ms: number | null;
  readonly exit_code: number | null;
  readonly stdout: ExecutionOutputStream | null;
  readonly stderr: ExecutionOutputStream | null;
  readonly cleanup_confirmed: boolean | null;
  readonly pipes_closed: boolean | null;
}

export interface ExecutionCorrelationExpectation {
  readonly hostEpoch: string;
  readonly requestId: string;
  readonly notebookId: string;
  readonly notebookRevision: number;
  readonly cellId: string;
  readonly sourceSha256: string;
}

export type NativeExecutionErrorCode =
  | 'invalid_request'
  | 'digest_mismatch'
  | 'unauthorized'
  | 'forbidden_origin'
  | 'invalid_host_or_target'
  | 'unknown_request'
  | 'stale_epoch'
  | 'duplicate_request'
  | 'busy'
  | 'session_history_full'
  | 'internal_error'
  | 'agent_stopping'
  | 'cleanup_unconfirmed';

const NATIVE_ERROR_CODES: ReadonlySet<string> = new Set<NativeExecutionErrorCode>([
  'invalid_request',
  'digest_mismatch',
  'unauthorized',
  'forbidden_origin',
  'invalid_host_or_target',
  'unknown_request',
  'stale_epoch',
  'duplicate_request',
  'busy',
  'session_history_full',
  'internal_error',
  'agent_stopping',
  'cleanup_unconfirmed',
]);

export interface NativeExecutionErrorBody {
  readonly version: typeof PYTHON_EXEC_PROTOCOL_VERSION;
  readonly code: NativeExecutionErrorCode;
}

export type ExecutionClientErrorKind =
  | 'diagnostic_only'
  | 'unauthenticated'
  | 'origin'
  | 'unknown_request'
  | 'stale_epoch'
  | 'duplicate_request'
  | 'busy'
  | 'session_history_full'
  | 'agent_stopping'
  | 'cleanup_unconfirmed'
  | 'rejected'
  | 'protocol_error'
  | 'mismatch'
  | 'network'
  | 'aborted'
  | 'invalid_source';

export class PythonExecutionClientError extends Error {
  constructor(
    readonly kind: ExecutionClientErrorKind,
    message: string,
    readonly remoteCode?: string,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'PythonExecutionClientError';
  }
}

const HEX_32 = /^[a-f0-9]{32}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const HEX_EVEN_PATTERN = /^(?:[0-9a-fA-F]{2})*$/;
const MAX_UNSIGNED_EXIT_CODE = 0xffffffff;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8_ENCODER = new TextEncoder();

/** Formats a validated runtime object into a concise label (e.g. `CPython 3.13.18` or `Lean 4.35.0`). */
export function formatConciseRuntimeIdentity(runtime: ValidatedRuntimeIdentity | null): string | null {
  if (!runtime) return null;
  return `${runtime.implementation} ${runtime.version}`;
}

/** Translates a native terminal state + reason into an honest user-facing explanation. */
export function describeTerminalReason(
  state: TerminalExecutionState,
  reason: string | null,
): string | null {
  if (state === 'cancelled' && reason === 'review_expired') {
    return 'Native approval expired after 60 seconds without confirmation. No Python code was executed.';
  }
  if (state === 'denied' || reason === 'not_approved') {
    return 'Execution was declined in the native Windows review window. No Python code was executed.';
  }
  if (state === 'timed_out' || reason === 'timed_out') {
    return 'Python execution reached the native 5-second wall-clock execution limit and was terminated.';
  }
  if (state === 'output_limit' || reason === 'output_limit') {
    return 'Python output exceeded the 65,536-byte per-stream capture ceiling and execution was stopped.';
  }
  if (state === 'resource_limit' || reason === 'cpu_limit') {
    return 'Python execution exceeded the native Windows job CPU quota and was terminated.';
  }
  if (state === 'failed') {
    if (reason === 'staging_cleanup_failed') {
      return 'Staging directory cleanup failed; the host has quarantined further runs until restarted.';
    }
    if (reason === 'cleanup_unconfirmed') {
      return 'Process cleanup could not be confirmed; the host has quarantined further runs until restarted.';
    }
    if (reason === 'stage_failed') {
      return 'Native host could not stage the immutable Python source snapshot.';
    }
    return reason
      ? `Native execution failed (${reason}).`
      : 'Native execution failed before completing cleanly.';
  }
  if (state === 'cancelled') {
    return 'Cancellation confirmed by the native Windows host.';
  }
  return null;
}

/** Returns true if a JS string contains unpaired UTF-16 surrogates (invalid Unicode scalar sequence). */
export function hasInvalidUnicodeScalar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/** Validates Unicode scalar sequences and exact UTF-8 byte length without normalizing source bytes. */
export function validateAndEncodePythonSource(
  source: string,
  maxBytes: number = PYTHON_EXEC_LIMITS.maxSourceUtf8Bytes,
):
  | Readonly<{ ok: true; bytes: Uint8Array; byteLength: number }>
  | Readonly<{ ok: false; message: string; byteLength: number }> {
  if (typeof source !== 'string') {
    return Object.freeze({ ok: false as const, message: 'Python source must be a string.', byteLength: 0 });
  }
  if (hasInvalidUnicodeScalar(source)) {
    return Object.freeze({
      ok: false as const,
      message: 'Python source contains invalid Unicode scalar sequences (unpaired surrogates).',
      byteLength: 0,
    });
  }
  const bytes = UTF8_ENCODER.encode(source);
  const cap = Math.max(1, Math.min(PYTHON_EXEC_LIMITS.maxSourceUtf8Bytes, maxBytes));
  if (bytes.byteLength > cap) {
    return Object.freeze({
      ok: false as const,
      message: `Python source is ${bytes.byteLength.toLocaleString()} UTF-8 bytes, exceeding the ${cap.toLocaleString()}-byte limit for single-cell review.`,
      byteLength: bytes.byteLength,
    });
  }
  return Object.freeze({ ok: true as const, bytes, byteLength: bytes.byteLength });
}

/** Computes exact lowercase 64-hex SHA-256 over exact UTF-8 source bytes via Web Crypto. */
export async function computePythonSourceSha256Hex(source: string): Promise<{
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly sha256: string;
}> {
  const checked = validateAndEncodePythonSource(source);
  if (!checked.ok) {
    throw new PythonExecutionClientError('invalid_source', checked.message);
  }
  const copy = new Uint8Array(checked.bytes.byteLength);
  copy.set(checked.bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return Object.freeze({
    bytes: checked.bytes,
    byteLength: checked.byteLength,
    sha256: hex,
  });
}

/** Generates a fresh 128-bit request ID as 32 lowercase hexadecimal characters. */
export function generateExecutionRequestId(): string {
  const random = new Uint8Array(16);
  crypto.getRandomValues(random);
  let hex = '';
  for (let i = 0; i < random.length; i += 1) {
    hex += random[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Bounded strict JSON decoder: rejects oversized payloads, nesting > maxDepth,
 * trailing tokens, duplicate member names, and prototype-pollution keys.
 */
export function decodeBoundedExecutionJson(
  text: string,
  maxBytes: number = PYTHON_EXEC_LIMITS.maxStatusResponseBytes,
): unknown {
  if (UTF8_ENCODER.encode(text).byteLength > maxBytes) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Execution response exceeded ${maxBytes} bytes.`,
    );
  }
  let at = 0;
  const len = text.length;

  function ws() {
    while (at < len) {
      const ch = text.charCodeAt(at);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        at += 1;
      } else {
        break;
      }
    }
  }

  function parseString(): string {
    const start = at;
    at += 1; // skip opening '"'
    while (at < len) {
      const ch = text[at];
      at += 1;
      if (ch === '\\') {
        if (at >= len) {
          throw new PythonExecutionClientError('protocol_error', 'Unterminated escape in JSON string.');
        }
        at += 1;
        continue;
      }
      if (ch === '"') {
        try {
          return JSON.parse(text.slice(start, at)) as string;
        } catch {
          throw new PythonExecutionClientError('protocol_error', 'Malformed JSON string literal.');
        }
      }
    }
    throw new PythonExecutionClientError('protocol_error', 'Unterminated JSON string literal.');
  }

  function parseValue(depth: number): unknown {
    if (depth > PYTHON_EXEC_LIMITS.maxJsonDepth) {
      throw new PythonExecutionClientError('protocol_error', 'JSON nesting depth exceeded.');
    }
    ws();
    if (at >= len) {
      throw new PythonExecutionClientError('protocol_error', 'Unexpected end of JSON payload.');
    }
    const ch = text[at];
    if (ch === '"') return parseString();
    if (ch === '{') {
      at += 1;
      const obj: Record<string, unknown> = Object.create(null);
      const seen = new Set<string>();
      ws();
      if (text[at] === '}') {
        at += 1;
        return obj;
      }
      while (at < len) {
        ws();
        if (text[at] !== '"') {
          throw new PythonExecutionClientError('protocol_error', 'Expected JSON object property name.');
        }
        const key = parseString();
        if (FORBIDDEN_JSON_KEYS.has(key)) {
          throw new PythonExecutionClientError('protocol_error', `Forbidden JSON key '${key}'.`);
        }
        if (seen.has(key)) {
          throw new PythonExecutionClientError('protocol_error', `Duplicate JSON key '${key}'.`);
        }
        seen.add(key);
        ws();
        if (text[at] !== ':') {
          throw new PythonExecutionClientError('protocol_error', "Expected ':' in JSON object.");
        }
        at += 1;
        obj[key] = parseValue(depth + 1);
        ws();
        if (text[at] === '}') {
          at += 1;
          return obj;
        }
        if (text[at] !== ',') {
          throw new PythonExecutionClientError('protocol_error', "Expected ',' or '}' in JSON object.");
        }
        at += 1;
      }
      throw new PythonExecutionClientError('protocol_error', 'Unterminated JSON object.');
    }
    if (ch === '[') {
      at += 1;
      const arr: unknown[] = [];
      ws();
      if (text[at] === ']') {
        at += 1;
        return arr;
      }
      while (at < len) {
        arr.push(parseValue(depth + 1));
        ws();
        if (text[at] === ']') {
          at += 1;
          return arr;
        }
        if (text[at] !== ',') {
          throw new PythonExecutionClientError('protocol_error', "Expected ',' or ']' in JSON array.");
        }
        at += 1;
      }
      throw new PythonExecutionClientError('protocol_error', 'Unterminated JSON array.');
    }
    const token = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(
      text.slice(at),
    )?.[0];
    if (!token) {
      throw new PythonExecutionClientError('protocol_error', 'Invalid JSON token.');
    }
    at += token.length;
    return JSON.parse(token) as unknown;
  }

  const parsed = parseValue(0);
  ws();
  if (at !== len) {
    throw new PythonExecutionClientError('protocol_error', 'Unexpected trailing characters in JSON response.');
  }
  return parsed;
}

export function assertRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PythonExecutionClientError('protocol_error', `${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

export function assertExactOrSubsetKeys(
  obj: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
) {
  const allowed = new Set([...required, ...optional]);
  for (const key of required) {
    if (!(key in obj)) {
      throw new PythonExecutionClientError('protocol_error', `${label} is missing required field '${key}'.`);
    }
  }
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new PythonExecutionClientError('protocol_error', `${label} contains unexpected field '${key}'.`);
    }
  }
}

export function validateOutputStream(raw: unknown, label: string): ExecutionOutputStream {
  const obj = assertRecord(raw, label);
  assertExactOrSubsetKeys(obj, ['encoding', 'data'], [], label);
  if (obj.encoding !== 'utf8' && obj.encoding !== 'hex') {
    throw new PythonExecutionClientError('protocol_error', `${label}.encoding must be 'utf8' or 'hex'.`);
  }
  if (typeof obj.data !== 'string') {
    throw new PythonExecutionClientError('protocol_error', `${label}.data must be a string.`);
  }
  if (obj.encoding === 'utf8') {
    if (hasInvalidUnicodeScalar(obj.data)) {
      throw new PythonExecutionClientError(
        'protocol_error',
        `${label} UTF-8 payload contains unpaired surrogates.`,
      );
    }
    if (UTF8_ENCODER.encode(obj.data).byteLength > PYTHON_EXEC_LIMITS.maxStreamRawBytes) {
      throw new PythonExecutionClientError(
        'protocol_error',
        `${label} UTF-8 payload exceeds ${PYTHON_EXEC_LIMITS.maxStreamRawBytes} bytes.`,
      );
    }
  } else {
    if (
      obj.data.length > PYTHON_EXEC_LIMITS.maxStreamHexChars ||
      !HEX_EVEN_PATTERN.test(obj.data)
    ) {
      throw new PythonExecutionClientError(
        'protocol_error',
        `${label} hex payload is malformed or exceeds 65,536 raw bytes.`,
      );
    }
  }
  return Object.freeze({ encoding: obj.encoding, data: obj.data });
}

export function validateRuntimeIdentity(raw: unknown): ValidatedRuntimeIdentity | null {
  if (raw === null) return null;
  const obj = assertRecord(raw, 'Execution runtime identity');
  assertExactOrSubsetKeys(
    obj,
    ['arch', 'build', 'implementation', 'version'],
    [],
    'Execution runtime identity',
  );
  const fields = ['arch', 'build', 'implementation', 'version'] as const;
  for (const field of fields) {
    const value = obj[field];
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > PYTHON_EXEC_LIMITS.maxRuntimeFieldLength
    ) {
      throw new PythonExecutionClientError(
        'protocol_error',
        `Invalid runtime.${field} in execution response.`,
      );
    }
  }
  return Object.freeze({
    arch: obj.arch as string,
    build: obj.build as string,
    implementation: obj.implementation as string,
    version: obj.version as string,
  });
}

/** Validates a native `{version: 1, code}` error payload strictly against Protocol v1. */
export function validateErrorResponse(raw: unknown): NativeExecutionErrorBody {
  const obj = assertRecord(raw, 'Execution error response');
  assertExactOrSubsetKeys(obj, ['version', 'code'], [], 'Execution error response');
  if (obj.version !== PYTHON_EXEC_PROTOCOL_VERSION) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Unsupported execution error protocol version '${String(obj.version)}'.`,
    );
  }
  if (typeof obj.code !== 'string' || !NATIVE_ERROR_CODES.has(obj.code)) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Unknown execution error code '${String(obj.code)}'.`,
    );
  }
  return Object.freeze({
    version: PYTHON_EXEC_PROTOCOL_VERSION,
    code: obj.code as NativeExecutionErrorCode,
  });
}

/**
 * Validates a `/host/execution/capabilities` response strictly against Astra's
 * authoritative Protocol v1 wire schema: `{ version: 1, host_epoch, python_available }`.
 */
export function validateCapabilitiesResponse(raw: unknown): HostExecutionCapabilities {
  const obj = assertRecord(raw, 'Capabilities response');
  assertExactOrSubsetKeys(
    obj,
    ['version', 'host_epoch', 'python_available'],
    [],
    'Capabilities response',
  );

  if (obj.version !== PYTHON_EXEC_PROTOCOL_VERSION) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Unsupported execution protocol version '${String(obj.version)}'.`,
    );
  }
  if (typeof obj.host_epoch !== 'string' || !HEX_32.test(obj.host_epoch)) {
    throw new PythonExecutionClientError(
      'protocol_error',
      'Invalid host_epoch in capabilities response (expected 32 lowercase hex characters).',
    );
  }
  if (typeof obj.python_available !== 'boolean') {
    throw new PythonExecutionClientError('protocol_error', 'Invalid python_available flag.');
  }

  return Object.freeze({
    version: PYTHON_EXEC_PROTOCOL_VERSION,
    host_epoch: obj.host_epoch,
    python_available: obj.python_available,
  });
}

const ACTIVE_RECORD_KEYS = [
  'version',
  'host_epoch',
  'request_id',
  'notebook_id',
  'notebook_revision',
  'cell_id',
  'source_sha256',
  'state',
] as const;

const TERMINAL_RECORD_KEYS = [
  ...ACTIVE_RECORD_KEYS,
  'reason',
  'runtime',
  'duration_ms',
  'exit_code',
  'stdout',
  'stderr',
  'cleanup_confirmed',
  'pipes_closed',
] as const;

/** Validates a `/prepare`, `/status`, or `/cancel` response and verifies exact correlation. */
export function validateExecutionStatusResponse(
  raw: unknown,
  expected: ExecutionCorrelationExpectation,
): PythonExecutionStatusResponse {
  const obj = assertRecord(raw, 'Execution status response');

  if (
    typeof obj.state !== 'string' ||
    (!isActiveExecutionState(obj.state) && !isTerminalExecutionState(obj.state))
  ) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Unknown execution lifecycle state '${String(obj.state)}'.`,
    );
  }

  const terminal = isTerminalExecutionState(obj.state);
  assertExactOrSubsetKeys(
    obj,
    terminal ? TERMINAL_RECORD_KEYS : ACTIVE_RECORD_KEYS,
    [],
    terminal ? 'Terminal execution status response' : 'Active execution status response',
  );

  if (obj.version !== PYTHON_EXEC_PROTOCOL_VERSION) {
    throw new PythonExecutionClientError('protocol_error', 'Unsupported execution status protocol version.');
  }
  if (typeof obj.host_epoch !== 'string' || !HEX_32.test(obj.host_epoch)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid host_epoch in execution response.');
  }
  if (typeof obj.request_id !== 'string' || !HEX_32.test(obj.request_id)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid request_id in execution response.');
  }
  if (typeof obj.notebook_id !== 'string' || !IDENTIFIER_PATTERN.test(obj.notebook_id)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid notebook_id in execution response.');
  }
  if (
    typeof obj.notebook_revision !== 'number' ||
    !Number.isSafeInteger(obj.notebook_revision) ||
    obj.notebook_revision < 1 ||
    obj.notebook_revision > PYTHON_EXEC_LIMITS.maxNotebookRevision
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid notebook_revision in execution response.');
  }
  if (typeof obj.cell_id !== 'string' || !IDENTIFIER_PATTERN.test(obj.cell_id)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid cell_id in execution response.');
  }
  if (typeof obj.source_sha256 !== 'string' || !HEX_64.test(obj.source_sha256)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid source_sha256 in execution response.');
  }

  // Exact correlation checks — reject foreign epochs, requests, notebooks, cells, revisions, or digests!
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
      'Host execution response did not match the submitted request correlation (epoch, request ID, notebook, cell, revision, or source SHA-256).',
    );
  }

  if (!terminal) {
    return Object.freeze({
      version: PYTHON_EXEC_PROTOCOL_VERSION,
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
    obj.reason.length > PYTHON_EXEC_LIMITS.maxReasonLength
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid reason in terminal execution response.');
  }

  const runtime = validateRuntimeIdentity(obj.runtime);

  if (
    typeof obj.duration_ms !== 'number' ||
    !Number.isSafeInteger(obj.duration_ms) ||
    obj.duration_ms < 0
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid duration_ms in terminal execution response.');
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
            throw new PythonExecutionClientError('protocol_error', 'Invalid exit_code in terminal execution response.');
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
    version: PYTHON_EXEC_PROTOCOL_VERSION,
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

export type ExecutionEndpointContext = 'capabilities' | 'prepare' | 'status' | 'cancel';

export function parseRemoteError(
  status: number,
  text: string,
  contentType: string | null,
  context: ExecutionEndpointContext,
): PythonExecutionClientError {
  let validatedCode: NativeExecutionErrorCode | undefined;
  if (contentType && contentType.toLowerCase().startsWith('application/json')) {
    try {
      const parsed = decodeBoundedExecutionJson(text, PYTHON_EXEC_LIMITS.maxErrorResponseBytes);
      validatedCode = validateErrorResponse(parsed).code;
    } catch {
      /* non-conforming JSON body handled below */
    }
  }

  // Ordinary diagnostic host (`notebook-local-agent.exe` without execution-transport)
  // rejects `/host/execution/capabilities` with 400 {"version":1,"code":"invalid_request"},
  // while other non-execution hosts may return 404 or 501.
  if (
    context === 'capabilities' &&
    (status === 404 ||
      status === 501 ||
      (status === 400 && validatedCode === 'invalid_request'))
  ) {
    return new PythonExecutionClientError(
      'diagnostic_only',
      'Connected local agent is diagnostic-only and does not expose experimental Python execution endpoints.',
      validatedCode ?? 'invalid_request',
      status,
    );
  }

  if (status === 401 || validatedCode === 'unauthorized') {
    return new PythonExecutionClientError(
      'unauthenticated',
      'Local agent session expired or was revoked. Reconnect Local Agent explicitly.',
      validatedCode ?? 'unauthorized',
      status,
    );
  }

  if (
    status === 403 ||
    validatedCode === 'forbidden_origin' ||
    validatedCode === 'invalid_host_or_target'
  ) {
    return new PythonExecutionClientError(
      'origin',
      validatedCode === 'invalid_host_or_target'
        ? 'Local execution request failed host/target boundary validation.'
        : 'Local execution request was refused by the host origin or Fetch-Metadata boundary.',
      validatedCode ?? 'forbidden_origin',
      status,
    );
  }

  if (status === 404 && validatedCode === 'unknown_request') {
    return new PythonExecutionClientError(
      'unknown_request',
      'Execution request is unknown to this host session (expired, cleared, or belongs to a prior session).',
      'unknown_request',
      status,
    );
  }

  if (status === 409) {
    if (validatedCode === 'stale_epoch') {
      return new PythonExecutionClientError(
        'stale_epoch',
        'Local execution host restarted with a new host epoch. Refresh connection or reconnect before running again.',
        'stale_epoch',
        status,
      );
    }
    if (validatedCode === 'duplicate_request') {
      return new PythonExecutionClientError(
        'duplicate_request',
        'Host rejected a duplicate execution request ID. Submit a new manual Run request instead.',
        'duplicate_request',
        status,
      );
    }
    if (validatedCode === 'busy') {
      return new PythonExecutionClientError(
        'busy',
        'Another Python review or execution request is already active on this host.',
        'busy',
        status,
      );
    }
  }

  if (status === 429 && validatedCode === 'session_history_full') {
    return new PythonExecutionClientError(
      'session_history_full',
      'This paired host session reached its 32-request RAM history limit. Disconnect and reconnect Local Agent for a fresh session.',
      'session_history_full',
      status,
    );
  }

  if (status === 503) {
    if (validatedCode === 'agent_stopping') {
      return new PythonExecutionClientError(
        'agent_stopping',
        'Local execution host is shutting down.',
        'agent_stopping',
        status,
      );
    }
    if (validatedCode === 'cleanup_unconfirmed') {
      return new PythonExecutionClientError(
        'cleanup_unconfirmed',
        'Local execution host is quarantined because a previous run could not confirm cleanup. Restart the host before running again.',
        'cleanup_unconfirmed',
        status,
      );
    }
  }

  if (status === 400 && validatedCode === 'digest_mismatch') {
    return new PythonExecutionClientError(
      'rejected',
      'Host rejected the request because source bytes did not match the SHA-256 digest.',
      'digest_mismatch',
      status,
    );
  }

  if (status === 400 && validatedCode === 'invalid_request') {
    return new PythonExecutionClientError(
      'rejected',
      'Host rejected the execution request as invalid.',
      'invalid_request',
      status,
    );
  }

  if (status === 500 && validatedCode === 'internal_error') {
    return new PythonExecutionClientError(
      'rejected',
      'Local execution host encountered an internal error.',
      'internal_error',
      status,
    );
  }

  return new PythonExecutionClientError(
    'protocol_error',
    `Unexpected local execution host response (HTTP ${status}${validatedCode ? `, ${validatedCode}` : ''}).`,
    validatedCode,
    status,
  );
}

export function mapTransportError(err: unknown): PythonExecutionClientError {
  if (err instanceof PythonExecutionClientError) return err;
  if (err instanceof ExecutionTransportError) {
    switch (err.kind) {
      case 'unauthenticated':
        return new PythonExecutionClientError('unauthenticated', err.message);
      case 'origin':
      case 'invalid_path':
        return new PythonExecutionClientError('origin', err.message);
      case 'oversized':
      case 'invalid_utf8':
        return new PythonExecutionClientError('protocol_error', err.message);
      case 'aborted':
        return new PythonExecutionClientError('aborted', err.message);
      case 'network':
        return new PythonExecutionClientError('network', err.message);
    }
  }
  return new PythonExecutionClientError('network', 'Local execution request failed.');
}

export function assertJsonContentType(contentType: string | null) {
  if (!contentType || !contentType.toLowerCase().startsWith('application/json')) {
    throw new PythonExecutionClientError(
      'protocol_error',
      'Execution host returned a non-JSON content type.',
    );
  }
}

/** Queries `/host/execution/capabilities` on the authenticated same-origin local host. */
export async function fetchExecutionCapabilities(
  transport: AuthorizedExecutionTransport,
  signal?: AbortSignal,
): Promise<HostExecutionCapabilities> {
  try {
    const res = await transport.post(
      '/host/execution/capabilities',
      JSON.stringify({ version: PYTHON_EXEC_PROTOCOL_VERSION }),
      { signal, maxResponseBytes: PYTHON_EXEC_LIMITS.maxCapabilitiesResponseBytes },
    );
    if (res.status !== 200) {
      throw parseRemoteError(res.status, res.text, res.contentType, 'capabilities');
    }
    assertJsonContentType(res.contentType);
    const decoded = decodeBoundedExecutionJson(
      res.text,
      PYTHON_EXEC_LIMITS.maxCapabilitiesResponseBytes,
    );
    return validateCapabilitiesResponse(decoded);
  } catch (err) {
    throw mapTransportError(err);
  }
}

/** Submits an immutable Python source snapshot for native manual review via `/prepare`. */
export async function preparePythonExecution(
  transport: AuthorizedExecutionTransport,
  payload: PythonPrepareRequestPayload,
  signal?: AbortSignal,
): Promise<PythonExecutionStatusResponse> {
  const checked = validateAndEncodePythonSource(payload.source);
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
    payload.notebook_revision > PYTHON_EXEC_LIMITS.maxNotebookRevision
  ) {
    throw new PythonExecutionClientError('invalid_source', 'Invalid notebook revision.');
  }

  const serialized = JSON.stringify(payload);
  if (UTF8_ENCODER.encode(serialized).byteLength > PYTHON_EXEC_LIMITS.maxPrepareBodyBytes) {
    throw new PythonExecutionClientError(
      'invalid_source',
      `Serialized prepare payload exceeds the ${PYTHON_EXEC_LIMITS.maxPrepareBodyBytes.toLocaleString()}-byte host limit.`,
    );
  }

  try {
    const res = await transport.post('/host/execution/python/prepare', serialized, {
      signal,
      maxResponseBytes: PYTHON_EXEC_LIMITS.maxStatusResponseBytes,
    });
    if (res.status !== 202) {
      throw parseRemoteError(res.status, res.text, res.contentType, 'prepare');
    }
    assertJsonContentType(res.contentType);
    const decoded = decodeBoundedExecutionJson(
      res.text,
      PYTHON_EXEC_LIMITS.maxStatusResponseBytes,
    );
    return validateExecutionStatusResponse(decoded, {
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

/** Polls `/host/execution/python/status` for the active request and verifies strict correlation. */
export async function pollPythonExecutionStatus(
  transport: AuthorizedExecutionTransport,
  expected: ExecutionCorrelationExpectation,
  signal?: AbortSignal,
): Promise<PythonExecutionStatusResponse> {
  const payload: PythonStatusRequestPayload = {
    version: PYTHON_EXEC_PROTOCOL_VERSION,
    host_epoch: expected.hostEpoch,
    request_id: expected.requestId,
  };
  try {
    const res = await transport.post('/host/execution/python/status', JSON.stringify(payload), {
      signal,
      maxResponseBytes: PYTHON_EXEC_LIMITS.maxStatusResponseBytes,
    });
    if (res.status !== 200) {
      throw parseRemoteError(res.status, res.text, res.contentType, 'status');
    }
    assertJsonContentType(res.contentType);
    const decoded = decodeBoundedExecutionJson(
      res.text,
      PYTHON_EXEC_LIMITS.maxStatusResponseBytes,
    );
    return validateExecutionStatusResponse(decoded, expected);
  } catch (err) {
    throw mapTransportError(err);
  }
}

/** Requests idempotent cancellation via `/host/execution/python/cancel` and validates correlation. */
export async function cancelPythonExecution(
  transport: AuthorizedExecutionTransport,
  expected: ExecutionCorrelationExpectation,
  signal?: AbortSignal,
): Promise<PythonExecutionStatusResponse> {
  const payload: PythonStatusRequestPayload = {
    version: PYTHON_EXEC_PROTOCOL_VERSION,
    host_epoch: expected.hostEpoch,
    request_id: expected.requestId,
  };
  try {
    const res = await transport.post('/host/execution/python/cancel', JSON.stringify(payload), {
      signal,
      maxResponseBytes: PYTHON_EXEC_LIMITS.maxStatusResponseBytes,
    });
    if (res.status !== 200) {
      throw parseRemoteError(res.status, res.text, res.contentType, 'cancel');
    }
    assertJsonContentType(res.contentType);
    const decoded = decodeBoundedExecutionJson(
      res.text,
      PYTHON_EXEC_LIMITS.maxStatusResponseBytes,
    );
    return validateExecutionStatusResponse(decoded, expected);
  } catch (err) {
    throw mapTransportError(err);
  }
}
