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
  maxStreamRawBytes: 65_536,
  maxStreamHexChars: 131_072,
  maxCapabilitiesResponseBytes: 4_096,
  maxStatusResponseBytes: 300_000,
  maxJsonDepth: 6,
  maxRuntimeIdentityLength: 160,
  maxDetailLength: 512,
  maxIdentifierLength: 128,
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

export interface HostExecutionCapabilities {
  readonly version: typeof PYTHON_EXEC_PROTOCOL_VERSION;
  readonly host_epoch: string;
  readonly experimental_execution_enabled: boolean;
  readonly python_available: boolean;
  readonly manual_review_required: boolean;
  readonly max_source_bytes: number;
  readonly max_stream_bytes: number;
  readonly runtime_identity: string | null;
  readonly unavailable_reason: string | null;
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
  readonly runtime_identity: string | null;
  readonly exit_code: number | null;
  readonly duration_ms: number | null;
  readonly stdout: ExecutionOutputStream | null;
  readonly stderr: ExecutionOutputStream | null;
  readonly cleanup_confirmed: boolean | null;
  readonly pipes_closed: boolean | null;
  readonly detail: string | null;
}

export interface ExecutionCorrelationExpectation {
  readonly hostEpoch: string;
  readonly requestId: string;
  readonly notebookId: string;
  readonly notebookRevision: number;
  readonly cellId: string;
  readonly sourceSha256: string;
}

export type ExecutionClientErrorKind =
  | 'diagnostic_only'
  | 'unauthenticated'
  | 'origin'
  | 'busy'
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
  ) {
    super(message);
    this.name = 'PythonExecutionClientError';
  }
}

const HEX_32 = /^[a-f0-9]{32}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const HOST_EPOCH_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const HEX_EVEN_PATTERN = /^(?:[0-9a-fA-F]{2})*$/;
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8_ENCODER = new TextEncoder();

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

function assertRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PythonExecutionClientError('protocol_error', `${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function assertExactOrSubsetKeys(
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

function validateOutputStream(raw: unknown, label: string): ExecutionOutputStream {
  const obj = assertRecord(raw, label);
  assertExactOrSubsetKeys(obj, ['encoding', 'data'], [], label);
  if (obj.encoding !== 'utf8' && obj.encoding !== 'hex') {
    throw new PythonExecutionClientError('protocol_error', `${label}.encoding must be 'utf8' or 'hex'.`);
  }
  if (typeof obj.data !== 'string') {
    throw new PythonExecutionClientError('protocol_error', `${label}.data must be a string.`);
  }
  if (obj.encoding === 'utf8') {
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

/** Validates a `/host/execution/capabilities` response strictly against Protocol v1. */
export function validateCapabilitiesResponse(raw: unknown): HostExecutionCapabilities {
  const obj = assertRecord(raw, 'Capabilities response');
  assertExactOrSubsetKeys(
    obj,
    [
      'version',
      'host_epoch',
      'experimental_execution_enabled',
      'python_available',
      'manual_review_required',
      'max_source_bytes',
      'max_stream_bytes',
    ],
    ['runtime_identity', 'unavailable_reason'],
    'Capabilities response',
  );

  if (obj.version !== PYTHON_EXEC_PROTOCOL_VERSION) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Unsupported execution protocol version '${String(obj.version)}'.`,
    );
  }
  if (typeof obj.host_epoch !== 'string' || !HOST_EPOCH_PATTERN.test(obj.host_epoch)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid host_epoch in capabilities response.');
  }
  if (
    typeof obj.experimental_execution_enabled !== 'boolean' ||
    typeof obj.python_available !== 'boolean' ||
    typeof obj.manual_review_required !== 'boolean'
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid capability boolean flags.');
  }
  if (obj.experimental_execution_enabled && obj.python_available && !obj.manual_review_required) {
    throw new PythonExecutionClientError(
      'protocol_error',
      'Refusing execution host that does not enforce native manual review.',
    );
  }
  if (
    typeof obj.max_source_bytes !== 'number' ||
    !Number.isSafeInteger(obj.max_source_bytes) ||
    obj.max_source_bytes < 1 ||
    obj.max_source_bytes > PYTHON_EXEC_LIMITS.maxSourceUtf8Bytes
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid max_source_bytes in capabilities response.');
  }
  if (
    typeof obj.max_stream_bytes !== 'number' ||
    !Number.isSafeInteger(obj.max_stream_bytes) ||
    obj.max_stream_bytes < 1 ||
    obj.max_stream_bytes > PYTHON_EXEC_LIMITS.maxStreamRawBytes
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid max_stream_bytes in capabilities response.');
  }
  const runtimeIdentity =
    obj.runtime_identity === undefined || obj.runtime_identity === null
      ? null
      : typeof obj.runtime_identity === 'string' &&
          obj.runtime_identity.length <= PYTHON_EXEC_LIMITS.maxRuntimeIdentityLength
        ? obj.runtime_identity
        : null;
  if (
    obj.runtime_identity !== undefined &&
    obj.runtime_identity !== null &&
    runtimeIdentity === null
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid runtime_identity in capabilities response.');
  }
  const unavailableReason =
    obj.unavailable_reason === undefined || obj.unavailable_reason === null
      ? null
      : typeof obj.unavailable_reason === 'string' &&
          obj.unavailable_reason.length <= PYTHON_EXEC_LIMITS.maxDetailLength
        ? obj.unavailable_reason
        : null;
  if (
    obj.unavailable_reason !== undefined &&
    obj.unavailable_reason !== null &&
    unavailableReason === null
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid unavailable_reason in capabilities response.');
  }

  return Object.freeze({
    version: PYTHON_EXEC_PROTOCOL_VERSION,
    host_epoch: obj.host_epoch,
    experimental_execution_enabled: obj.experimental_execution_enabled,
    python_available: obj.python_available,
    manual_review_required: obj.manual_review_required,
    max_source_bytes: obj.max_source_bytes,
    max_stream_bytes: obj.max_stream_bytes,
    runtime_identity: runtimeIdentity,
    unavailable_reason: unavailableReason,
  });
}

/** Validates a `/prepare`, `/status`, or `/cancel` response and verifies exact correlation. */
export function validateExecutionStatusResponse(
  raw: unknown,
  expected: ExecutionCorrelationExpectation,
): PythonExecutionStatusResponse {
  const obj = assertRecord(raw, 'Execution status response');
  assertExactOrSubsetKeys(
    obj,
    [
      'version',
      'host_epoch',
      'request_id',
      'notebook_id',
      'notebook_revision',
      'cell_id',
      'source_sha256',
      'state',
    ],
    [
      'runtime_identity',
      'exit_code',
      'duration_ms',
      'stdout',
      'stderr',
      'cleanup_confirmed',
      'pipes_closed',
      'detail',
    ],
    'Execution status response',
  );

  if (obj.version !== PYTHON_EXEC_PROTOCOL_VERSION) {
    throw new PythonExecutionClientError('protocol_error', 'Unsupported execution status protocol version.');
  }
  if (typeof obj.host_epoch !== 'string' || !HOST_EPOCH_PATTERN.test(obj.host_epoch)) {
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
    obj.notebook_revision < 1
  ) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid notebook_revision in execution response.');
  }
  if (typeof obj.cell_id !== 'string' || !IDENTIFIER_PATTERN.test(obj.cell_id)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid cell_id in execution response.');
  }
  if (typeof obj.source_sha256 !== 'string' || !HEX_64.test(obj.source_sha256)) {
    throw new PythonExecutionClientError('protocol_error', 'Invalid source_sha256 in execution response.');
  }
  if (
    typeof obj.state !== 'string' ||
    (!isActiveExecutionState(obj.state) && !isTerminalExecutionState(obj.state))
  ) {
    throw new PythonExecutionClientError(
      'protocol_error',
      `Unknown execution lifecycle state '${String(obj.state)}'.`,
    );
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

  const terminal = isTerminalExecutionState(obj.state);

  const runtimeIdentity =
    obj.runtime_identity === undefined || obj.runtime_identity === null
      ? null
      : typeof obj.runtime_identity === 'string' &&
          obj.runtime_identity.length <= PYTHON_EXEC_LIMITS.maxRuntimeIdentityLength
        ? obj.runtime_identity
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid runtime_identity.');
          })();

  const exitCode =
    obj.exit_code === undefined || obj.exit_code === null
      ? null
      : typeof obj.exit_code === 'number' && Number.isSafeInteger(obj.exit_code)
        ? obj.exit_code
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid exit_code.');
          })();

  const durationMs =
    obj.duration_ms === undefined || obj.duration_ms === null
      ? null
      : typeof obj.duration_ms === 'number' && Number.isFinite(obj.duration_ms) && obj.duration_ms >= 0
        ? obj.duration_ms
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid duration_ms.');
          })();

  const stdout =
    obj.stdout === undefined || obj.stdout === null
      ? terminal
        ? (() => {
            throw new PythonExecutionClientError('protocol_error', 'Terminal result is missing stdout stream.');
          })()
        : null
      : validateOutputStream(obj.stdout, 'stdout');

  const stderr =
    obj.stderr === undefined || obj.stderr === null
      ? terminal
        ? (() => {
            throw new PythonExecutionClientError('protocol_error', 'Terminal result is missing stderr stream.');
          })()
        : null
      : validateOutputStream(obj.stderr, 'stderr');

  const cleanupConfirmed =
    obj.cleanup_confirmed === undefined || obj.cleanup_confirmed === null
      ? null
      : typeof obj.cleanup_confirmed === 'boolean'
        ? obj.cleanup_confirmed
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid cleanup_confirmed flag.');
          })();

  const pipesClosed =
    obj.pipes_closed === undefined || obj.pipes_closed === null
      ? null
      : typeof obj.pipes_closed === 'boolean'
        ? obj.pipes_closed
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid pipes_closed flag.');
          })();

  const detail =
    obj.detail === undefined || obj.detail === null
      ? null
      : typeof obj.detail === 'string' && obj.detail.length <= PYTHON_EXEC_LIMITS.maxDetailLength
        ? obj.detail
        : (() => {
            throw new PythonExecutionClientError('protocol_error', 'Invalid detail message.');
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
    runtime_identity: runtimeIdentity,
    exit_code: exitCode,
    duration_ms: durationMs,
    stdout,
    stderr,
    cleanup_confirmed: cleanupConfirmed,
    pipes_closed: pipesClosed,
    detail,
  });
}

function parseRemoteError(status: number, text: string, contentType: string | null): PythonExecutionClientError {
  if (status === 404 || status === 501) {
    return new PythonExecutionClientError(
      'diagnostic_only',
      'Connected local agent is diagnostic-only and does not expose experimental Python execution endpoints.',
      'not_implemented',
    );
  }
  if (status === 401) {
    return new PythonExecutionClientError(
      'unauthenticated',
      'Local agent session expired or was revoked. Reconnect Local Agent explicitly.',
      'unauthorized',
    );
  }
  if (status === 403) {
    return new PythonExecutionClientError(
      'origin',
      'Local execution request was refused by the host origin or session boundary.',
      'forbidden',
    );
  }
  if (contentType && contentType.toLowerCase().startsWith('application/json')) {
    try {
      const parsed = decodeBoundedExecutionJson(text, 4_096);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const code = typeof rec.code === 'string' ? rec.code : undefined;
        const msg =
          typeof rec.message === 'string' && rec.message.length <= 256
            ? rec.message
            : undefined;
        if (status === 409 || code === 'execution_busy' || code === 'busy') {
          return new PythonExecutionClientError(
            'busy',
            msg ?? 'Another Python review or execution request is already active on this host.',
            code ?? 'execution_busy',
          );
        }
        return new PythonExecutionClientError(
          'rejected',
          msg ?? `Local execution host rejected request (${code ?? `HTTP ${status}`}).`,
          code,
        );
      }
    } catch {
      /* fall through to generic protocol error */
    }
  }
  if (status === 409) {
    return new PythonExecutionClientError(
      'busy',
      'Another Python review or execution request is already active on this host.',
      'execution_busy',
    );
  }
  return new PythonExecutionClientError(
    'protocol_error',
    `Unexpected local execution host response (HTTP ${status}).`,
  );
}

function mapTransportError(err: unknown): PythonExecutionClientError {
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

function assertJsonContentType(contentType: string | null) {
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
      throw parseRemoteError(res.status, res.text, res.contentType);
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
  if (!HOST_EPOCH_PATTERN.test(payload.host_epoch)) {
    throw new PythonExecutionClientError('invalid_source', 'Invalid host epoch.');
  }

  try {
    const res = await transport.post('/host/execution/python/prepare', JSON.stringify(payload), {
      signal,
      maxResponseBytes: PYTHON_EXEC_LIMITS.maxStatusResponseBytes,
    });
    if (res.status !== 200 && res.status !== 202) {
      throw parseRemoteError(res.status, res.text, res.contentType);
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
      throw parseRemoteError(res.status, res.text, res.contentType);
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
    if (res.status !== 200 && res.status !== 202) {
      throw parseRemoteError(res.status, res.text, res.contentType);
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
