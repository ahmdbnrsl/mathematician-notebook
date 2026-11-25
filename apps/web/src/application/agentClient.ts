// Diagnostic-only client. Credentials live in closure memory, never notebook state.
export type AgentStatus = Readonly<{
    protocol_version: 1;
    agent_version: string;
    session_id: string;
    lifecycle: 'running';
    capabilities: readonly [
        'probe',
        'status'
    ];
}>;
export type ExecutionEndpointPath =
    | '/host/execution/capabilities'
    | '/host/execution/python/prepare'
    | '/host/execution/python/status'
    | '/host/execution/python/cancel'
    | '/host/execution/lean/capabilities'
    | '/host/execution/lean/prepare'
    | '/host/execution/lean/status'
    | '/host/execution/lean/cancel';

export interface AuthorizedExecutionResponse {
    readonly status: number;
    readonly contentType: string | null;
    readonly text: string;
}

export interface AuthorizedExecutionTransport {
    readonly sessionId: string;
    post(
        path: ExecutionEndpointPath,
        body: string,
        options?: {
            readonly signal?: AbortSignal;
            readonly timeoutMs?: number;
            readonly maxResponseBytes?: number;
        },
    ): Promise<AuthorizedExecutionResponse>;
}

const ALLOWED_EXECUTION_PATHS: ReadonlySet<string> = new Set<ExecutionEndpointPath>([
    '/host/execution/capabilities',
    '/host/execution/python/prepare',
    '/host/execution/python/status',
    '/host/execution/python/cancel',
    '/host/execution/lean/capabilities',
    '/host/execution/lean/prepare',
    '/host/execution/lean/status',
    '/host/execution/lean/cancel',
]);
const DEFAULT_EXECUTION_MAX_RESPONSE_BYTES = 819_200;
const HARD_EXECUTION_MAX_RESPONSE_BYTES = 819_200;

export class ExecutionTransportError extends Error {
    constructor(
        readonly kind: 'unauthenticated' | 'origin' | 'invalid_path' | 'oversized' | 'invalid_utf8' | 'aborted' | 'network',
        message: string,
    ) {
        super(message);
        this.name = 'ExecutionTransportError';
    }
}

export type ConnectionState = {
    kind: 'unpaired';
} | {
    kind: 'pairing';
    requestId: string;
    deadline: number;
} | {
    kind: 'checking';
} | {
    kind: 'connected';
    status: AgentStatus;
    checkedAt: number;
} | {
    kind: 'disconnected';
    reason: 'network' | 'expired' | 'revoked' | 'stopping' | 'cancelled';
    revocationConfirmed?: boolean;
} | {
    kind: 'incompatible';
    reason: 'version' | 'schema';
} | {
    kind: 'error';
    code: 'busy' | 'denied' | 'rate_limited' | 'unavailable';
};
class ProtocolError extends Error {
    constructor(readonly reason: 'version' | 'schema' = 'schema') {
        super('Incompatible diagnostic response');
    }
}
class RemoteError extends Error {
    constructor(readonly code: string) {
        super('Agent request rejected');
    }
}
const ORIGIN = 'http://127.0.0.1:5173';
const hex = (s: unknown, n: number): s is string => typeof s === 'string' && new RegExp(`^[a-f0-9]{${n}}$`).test(s);
function shape(v: unknown, keys: string[]): asserts v is Record<string, unknown> {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== keys.sort().join(','))
        throw new ProtocolError();
}
/** Small bounded JSON decoder: rejects duplicate decoded member names and depth >4. */
export function decodeDiagnostic(text: string): unknown {
    if (new TextEncoder().encode(text).length > 512)
        throw new ProtocolError();
    let at = 0;
    const ws = () => {
        while (/[\t\n\r ]/.test(text[at] ?? '!'))
            at++;
    };
    function string(): string {
        const start = at++;
        while (at < text.length) {
            const c = text[at++];
            if (c === '\\') {
                at++;
                continue;
            }
            if (c === '"') {
                try {
                    return JSON.parse(text.slice(start, at)) as string;
                }
                catch {
                    throw new ProtocolError();
                }
            }
        }
        throw new ProtocolError();
    }
    function value(depth: number): unknown {
        if (depth > 4)
            throw new ProtocolError();
        ws();
        const c = text[at];
        if (c === '"')
            return string();
        if (c === '{' || c === '[') {
            at++;
            const object = c === '{';
            const end = object ? '}' : ']';
            const out: Record<string, unknown> = Object.create(null);
            const array: unknown[] = [];
            const keys = new Set<string>();
            ws();
            if (text[at] === end) {
                at++;
                return object ? out : array;
            }
            while (at < text.length) {
                ws();
                if (object) {
                    if (text[at] !== '"')
                        throw new ProtocolError();
                    const key = string();
                    if (keys.has(key))
                        throw new ProtocolError();
                    keys.add(key);
                    ws();
                    if (text[at++] !== ':')
                        throw new ProtocolError();
                    out[key] = value(depth + 1);
                }
                else
                    array.push(value(depth + 1));
                ws();
                if (text[at] === end) {
                    at++;
                    return object ? out : array;
                }
                if (text[at++] !== ',')
                    throw new ProtocolError();
            }
            throw new ProtocolError();
        }
        const token = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(at))?.[0];
        if (!token)
            throw new ProtocolError();
        at += token.length;
        return JSON.parse(token) as unknown;
    }
    const result = value(0);
    ws();
    if (at !== text.length)
        throw new ProtocolError();
    return result;
}
export function validateStatus(v: unknown): AgentStatus {
    shape(v, ['protocol_version', 'agent_version', 'session_id', 'lifecycle', 'capabilities']);
    if (v.protocol_version !== 1)
        throw new ProtocolError('version');
    if (typeof v.agent_version !== 'string' || !/^\d+\.\d+\.\d+[A-Za-z0-9.+-]*$/.test(v.agent_version) || v.agent_version.length > 32 || !hex(v.session_id, 64) || v.lifecycle !== 'running' || !Array.isArray(v.capabilities) || v.capabilities.length !== 2 || v.capabilities[0] !== 'probe' || v.capabilities[1] !== 'status')
        throw new ProtocolError();
    return v as unknown as AgentStatus;
}
async function bounded(response: Response) {
    if (response.headers.get('content-type') !== 'application/json' || !response.body)
        throw new ProtocolError();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            size += value.length;
            if (size > 512)
                throw new ProtocolError();
            chunks.push(value);
        }
    }
    finally {
        await reader.cancel().catch(() => {
        });
        reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
        bytes.set(c, at);
        at += c.length;
    }
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    catch {
        throw new ProtocolError();
    }
    return decodeDiagnostic(text);
}
export function createAgentClient(notify: (state: ConnectionState) => void) {
    let generation = 0, token = '', session = '', expires = 0, disposed = false, checking = false;
    let poll: ReturnType<typeof setTimeout> | undefined, stale: ReturnType<typeof setTimeout> | undefined, expiry: ReturnType<typeof setTimeout> | undefined;
    const requests = new Set<AbortController>();
    let pendingSecret: {
        value: string;
    } | undefined;
    const current = (g: number) => !disposed && generation === g;
    function clear() {
        generation++;
        token = '';
        session = '';
        expires = 0;
        checking = false;
        if (pendingSecret)
            pendingSecret.value = '';
        pendingSecret = undefined;
        clearTimeout(poll);
        clearTimeout(stale);
        clearTimeout(expiry);
        for (const c of requests)
            c.abort();
        requests.clear();
    }
    function send(s: ConnectionState) {
        if (!disposed)
            notify(s);
    }
    function lost(reason: 'network' | 'expired' | 'revoked' | 'stopping' | 'cancelled') {
        clear();
        send({ kind: 'disconnected', reason });
    }
    function failure(e: unknown) {
        if (e instanceof ProtocolError) {
            clear();
            send({ kind: 'incompatible', reason: e.reason });
        }
        else if (e instanceof RemoteError) {
            if (e.code === 'agent_stopping')
                lost('stopping');
        else if (['unauthorized', 'forbidden_origin', 'pairing_required', 'pair_expired'].includes(e.code))
                lost('expired');
            else {
                clear();
                send({ kind: 'error', code: e.code === 'pair_busy' ? 'busy' : e.code === 'pair_denied' ? 'denied' : e.code === 'rate_limited' ? 'rate_limited' : 'unavailable' });
            }
        }
        else
            lost('network');
    }
    async function request(path: string, body: string, capability = '', revoke = false) {
        if (location.origin !== ORIGIN)
            throw new RemoteError('unavailable');
        const controller = new AbortController();
        requests.add(controller);
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
            const response = await fetch(path, { method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal, headers: { 'Content-Type': path === '/probe' ? 'text/plain' : 'application/json', ...(capability ? { 'X-Session-Capability': capability } : {}) }, body });
            if (revoke && response.status === 204)
                return null;
            if (revoke && response.ok)
                throw new ProtocolError();
            if (response.status === 404)
                throw new RemoteError('unavailable');
            const value = await bounded(response);
            if (!response.ok) {
                shape(value, ['version', 'code']);
                const codes: Record<string, number> = { invalid_request: 400, forbidden_origin: 403, unauthorized: 401, pairing_required: 401, pair_busy: 409, rate_limited: 429, pair_expired: 410, pair_denied: 410, agent_stopping: 503, internal_error: 500 };
                if (value.version !== 1 || typeof value.code !== 'string' || codes[value.code] !== response.status)
                    throw new ProtocolError();
                throw new RemoteError(value.code);
            }
            return { status: response.status, value };
        }
        finally {
            clearTimeout(timer);
            requests.delete(controller);
        }
    }
    const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    async function checkStatus() {
        if (disposed || checking || !token)
            return;
        if (performance.now() >= expires) {
            lost('expired');
            return;
        }
        checking = true;
        clearTimeout(poll);
        clearTimeout(stale);
        const g = generation;
        send({ kind: 'checking' });
        try {
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    const result = await request('/probe', 'status', token);
                    if (!current(g))
                        return;
                    if (result?.status !== 200)
                        throw new ProtocolError();
                    const status = validateStatus(result.value);
                    if (status.session_id !== session) {
                        lost('revoked');
                        return;
                    }
                    if (performance.now() >= expires) {
                        lost('expired');
                        return;
                    }
                    const checkedAt = performance.now();
                    send({ kind: 'connected', status, checkedAt });
                    clearTimeout(stale);
                    stale = setTimeout(() => {
                        if (current(g))
                            send({ kind: 'checking' });
                    }, 15000);
                    if (!document.hidden)
                        poll = setTimeout(() => void checkStatus(), 10000);
                    return;
                }
                catch (e) {
                    if (!current(g))
                        return;
                    send({ kind: 'disconnected', reason: 'network' });
                    if (e instanceof ProtocolError || e instanceof RemoteError || attempt === 2) {
                        failure(e);
                        return;
                    }
                    await pause((attempt + 1) * 1000);
                    if (!current(g) || document.hidden)
                        return;
                }
            }
        }
        finally {
            if (current(g))
                checking = false;
        }
    }
    async function pair() {
        if (disposed)
            return;
        clear();
        const g = generation;
        const secret = { value: Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('') };
        pendingSecret = secret;
        send({ kind: 'checking' });
        try {
            const began = performance.now();
            const result = await request('/host/pair/start', JSON.stringify({ version: 1, claim_secret: secret.value }));
            if (!current(g))
                return;
            if (result?.status !== 200)
                throw new ProtocolError();
            shape(result.value, ['version', 'request_id', 'expires_in_ms']);
            const v = result.value;
            if (v.version !== 1 || !hex(v.request_id, 32) || v.expires_in_ms !== 60000)
                throw new ProtocolError();
            const id = v.request_id, deadline = began + 60000;
            send({ kind: 'pairing', requestId: id, deadline });
            for (let i = 0; i < 30; i++) {
                await pause(2000);
                if (!current(g))
                    return;
                if (performance.now() >= deadline)
                    throw new RemoteError('pair_expired');
                if (document.hidden)
                    continue;
                const sent = performance.now();
                const claim = await request('/host/pair/claim', JSON.stringify({ version: 1, request_id: id, claim_secret: secret.value }));
                if (!current(g))
                    return;
                if (claim?.status === 202) {
                    shape(claim.value, ['version', 'state']);
                    if (claim.value.version !== 1 || claim.value.state !== 'pending')
                        throw new ProtocolError();
                    continue;
                }
                if (claim?.status !== 200)
                    throw new ProtocolError();
                shape(claim.value, ['version', 'session_id', 'capability', 'expires_in_ms']);
                const c = claim.value;
                if (c.version !== 1 || !hex(c.session_id, 64) || !hex(c.capability, 64) || c.expires_in_ms !== 600000)
                    throw new ProtocolError();
                token = c.capability;
                session = c.session_id;
                expires = sent + 600000;
                secret.value = '';
                expiry = setTimeout(() => {
                    if (current(g))
                        lost('expired');
                }, Math.max(0, expires - performance.now()));
                await checkStatus();
                return;
            }
            throw new RemoteError('pair_expired');
        }
        catch (e) {
            if (current(g))
                failure(e);
        }
        finally {
            secret.value = '';
            if (pendingSecret === secret)
                pendingSecret = undefined;
        }
    }
    async function disconnect() {
        // A prior disconnect already cleared browser authority. Do not abort its
        // revoke request or replace its outcome (or a known expired state).
        if (disposed || (!token && !pendingSecret))
            return;
        const old = token;
        clear();
        const g = generation;
        let confirmed = false;
        send({ kind: 'disconnected', reason: 'revoked', revocationConfirmed: false });
        try {
            if (old) {
                await request('/host/session/revoke', '{"version":1}', old, true);
                confirmed = true;
            }
        }
        catch { /* local clearing is unconditional */
        }
        if (current(g))
            send({ kind: 'disconnected', reason: 'revoked', revocationConfirmed: confirmed });
    }
    function hidden() {
        clearTimeout(poll);
        if (!document.hidden && token)
            void checkStatus();
    }
    function pagehide() {
        clear();
        send({ kind: 'unpaired' });
    }
    function pageshow(e: PageTransitionEvent) {
        if (e.persisted)
            pagehide();
    }
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', pagehide);
    window.addEventListener('pageshow', pageshow);
    function getExecutionTransport(): AuthorizedExecutionTransport | null {
        if (disposed || !token || !session || performance.now() >= expires)
            return null;
        const capturedGeneration = generation;
        const capturedSession = session;
        return Object.freeze({
            sessionId: capturedSession,
            async post(
                path: ExecutionEndpointPath,
                body: string,
                options?: {
                    readonly signal?: AbortSignal;
                    readonly timeoutMs?: number;
                    readonly maxResponseBytes?: number;
                },
            ): Promise<AuthorizedExecutionResponse> {
                if (!ALLOWED_EXECUTION_PATHS.has(path)) {
                    throw new ExecutionTransportError('invalid_path', 'Disallowed local execution endpoint path.');
                }
                if (location.origin !== ORIGIN) {
                    throw new ExecutionTransportError('origin', 'Local execution is restricted to the exact trusted loopback origin.');
                }
                if (new URL(path, location.origin).origin !== ORIGIN) {
                    throw new ExecutionTransportError('origin', 'Cross-origin execution requests are forbidden.');
                }
                if (!current(capturedGeneration) || !token || performance.now() >= expires) {
                    throw new ExecutionTransportError('unauthenticated', 'Local agent session is no longer active.');
                }
                const maxBytes = Math.max(
                    512,
                    Math.min(
                        HARD_EXECUTION_MAX_RESPONSE_BYTES,
                        options?.maxResponseBytes ?? DEFAULT_EXECUTION_MAX_RESPONSE_BYTES,
                    ),
                );
                const timeoutMs = Math.max(1000, Math.min(15000, options?.timeoutMs ?? 8000));
                const controller = new AbortController();
                requests.add(controller);
                const onExternalAbort = () => controller.abort();
                if (options?.signal) {
                    if (options.signal.aborted) {
                        requests.delete(controller);
                        throw new ExecutionTransportError('aborted', 'Execution request was aborted.');
                    }
                    options.signal.addEventListener('abort', onExternalAbort, { once: true });
                }
                const timer = setTimeout(() => controller.abort(), timeoutMs);
                try {
                    const response = await fetch(path, {
                        method: 'POST',
                        credentials: 'omit',
                        redirect: 'error',
                        referrerPolicy: 'no-referrer',
                        cache: 'no-store',
                        signal: controller.signal,
                        headers: {
                            'Content-Type': 'application/json',
                            'X-Session-Capability': token,
                        },
                        body,
                    });
                    if (!current(capturedGeneration)) {
                        throw new ExecutionTransportError('unauthenticated', 'Local agent session changed while request was in flight.');
                    }
                    const contentType = response.headers.get('content-type');
                    let bytes: Uint8Array;
                    if (response.body) {
                        const reader = response.body.getReader();
                        const chunks: Uint8Array[] = [];
                        let size = 0;
                        try {
                            for (;;) {
                                const { done, value } = await reader.read();
                                if (done) break;
                                size += value.length;
                                if (size > maxBytes) {
                                    throw new ExecutionTransportError(
                                        'oversized',
                                        `Execution response exceeded ${maxBytes} UTF-8 bytes.`,
                                    );
                                }
                                chunks.push(value);
                            }
                        } finally {
                            await reader.cancel().catch(() => {});
                            reader.releaseLock();
                        }
                        bytes = new Uint8Array(size);
                        let offset = 0;
                        for (const c of chunks) {
                            bytes.set(c, offset);
                            offset += c.length;
                        }
                    } else {
                        const fallbackText = await response.text();
                        bytes = new TextEncoder().encode(fallbackText);
                        if (bytes.length > maxBytes) {
                            throw new ExecutionTransportError(
                                'oversized',
                                `Execution response exceeded ${maxBytes} UTF-8 bytes.`,
                            );
                        }
                    }
                    let text: string;
                    try {
                        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
                    } catch {
                        throw new ExecutionTransportError('invalid_utf8', 'Execution response was not valid UTF-8.');
                    }
                    return Object.freeze({ status: response.status, contentType, text });
                } catch (err) {
                    if (err instanceof ExecutionTransportError) throw err;
                    if (controller.signal.aborted) {
                        throw new ExecutionTransportError(
                            !current(capturedGeneration) ? 'unauthenticated' : 'aborted',
                            !current(capturedGeneration)
                                ? 'Local agent session ended during execution request.'
                                : 'Local execution request timed out or was aborted.',
                        );
                    }
                    throw new ExecutionTransportError('network', 'Local execution host could not be reached.');
                } finally {
                    clearTimeout(timer);
                    options?.signal?.removeEventListener('abort', onExternalAbort);
                    requests.delete(controller);
                }
            },
        });
    }

    return { pair, checkStatus, disconnect, getExecutionTransport, cancelPairing: () => {
            clear();
            send({ kind: 'unpaired' });
        }, dispose: () => {
            clear();
            disposed = true;
            document.removeEventListener('visibilitychange', hidden);
            window.removeEventListener('pagehide', pagehide);
            window.removeEventListener('pageshow', pageshow);
        } };
}
