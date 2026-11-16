import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAgentClient, decodeDiagnostic, validateStatus, type ConnectionState } from './agentClient';
const id = 'a'.repeat(32), session = 'b'.repeat(64), capability = 'c'.repeat(64);
const status = { protocol_version: 1, agent_version: '0.0.1', session_id: session, lifecycle: 'running', capabilities: ['probe', 'status'] };
const json = (v: unknown, code = 200) => new Response(JSON.stringify(v), { status: code, headers: { 'Content-Type': 'application/json' } });
let states: ConnectionState[], client: ReturnType<typeof createAgentClient>, fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
let doc: EventTarget & {
    hidden: boolean;
}, win: EventTarget;
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    doc = Object.assign(new EventTarget(), { hidden: false });
    win = new EventTarget();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:5173' });
    fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    states = [];
    client = createAgentClient(s => states.push(s));
});
afterEach(() => {
    client.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
function startResponses() {
    fetcher.mockResolvedValueOnce(json({ version: 1, request_id: id, expires_in_ms: 60000 })).mockResolvedValueOnce(json({ version: 1, session_id: session, capability, expires_in_ms: 600000 }));
}
async function paired() {
    startResponses();
    fetcher.mockResolvedValueOnce(json(status));
    const run = client.pair();
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    expect(states.at(-1)?.kind).toBe('connected');
}
it('rejects ambiguous, trailing, deep and oversized JSON plus invalid status shapes', () => {
    for (const s of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{}x', '[1,]', '{"a":}', '[[[[[[]]]]]]', ' '.repeat(513), '"\\x"'])
        expect(() => decodeDiagnostic(s)).toThrow();
    expect(validateStatus(decodeDiagnostic(JSON.stringify(status)))).toEqual(status);
    for (const v of [{ ...status, extra: 1 }, { ...status, protocol_version: 2 }, { ...status, session_id: 'x' }, { ...status, lifecycle: 'stopped' }, { ...status, capabilities: ['status', 'probe'] }, { ...status, agent_version: 'x'.repeat(33) }])
        expect(() => validateStatus(v)).toThrow();
});
it('makes no load requests, installs no public secrets and requires status after a claim', async () => {
    expect(fetcher).not.toHaveBeenCalled();
    await paired();
    expect(fetcher.mock.calls.map(c => c[0])).toEqual(['/host/pair/start', '/host/pair/claim', '/probe']);
    expect(JSON.stringify(states)).not.toContain(capability);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).claim_secret).toMatch(/^[a-f0-9]{64}$/);
    for (const [, init] of fetcher.mock.calls)
        expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client.disconnect();
    expect(states.at(-1)).toEqual({ kind: 'disconnected', reason: 'revoked', revocationConfirmed: true });
});
it('does not display connected for claim success followed by invalid diagnostics', async () => {
    startResponses();
    fetcher.mockResolvedValueOnce(json({ ...status, session_id: 'd'.repeat(64) }));
    const p = client.pair();
    await vi.advanceTimersByTimeAsync(2000);
    await p;
    expect(states.some(s => s.kind === 'connected')).toBe(false);
    expect(states.at(-1)).toEqual({ kind: 'disconnected', reason: 'revoked' });
});
it('cancel prevents a late pairing response from restoring authority', async () => {
    let resolve!: (v: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise(r => {
        resolve = r;
    }));
    const p = client.pair();
    client.cancelPairing();
    resolve(json({ version: 1, request_id: id, expires_in_ms: 60000 }));
    await p;
    await vi.advanceTimersByTimeAsync(65000);
    expect(states.at(-1)).toEqual({ kind: 'unpaired' });
    expect(fetcher).toHaveBeenCalledTimes(1);
});
it('stops after two read-only retries and never retries pairing', async () => {
    startResponses();
    fetcher.mockRejectedValue(new TypeError('network'));
    const p = client.pair();
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(states.at(-1)).toEqual({ kind: 'disconnected', reason: 'network' });
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledTimes(5);
});
it.each([401, 403])('clears authorization on %s without retry', async (code) => {
    await paired();
    fetcher.mockResolvedValueOnce(json({ version: 1, code: code === 403 ? 'forbidden_origin' : 'unauthorized' }, code));
    await client.checkStatus();
    await vi.advanceTimersByTimeAsync(30000);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(states.at(-1)?.kind).toBe('disconnected');
});
it.each([200, 202, 500])('never claims confirmed revocation for HTTP %s', async (code) => {
    await paired();
    fetcher.mockResolvedValueOnce(json({}, code));
    await client.disconnect();
    expect(states.at(-1)).toMatchObject({ kind: 'disconnected', revocationConfirmed: false });
});
it('reports unconfirmed revocation on transport loss and ignores late status', async () => {
    await paired();
    let resolve!: (v: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise(r => {
        resolve = r;
    }));
    const check = client.checkStatus();
    fetcher.mockRejectedValueOnce(new Error('offline'));
    await client.disconnect();
    resolve(json(status));
    await check;
    expect(states.at(-1)).toMatchObject({ kind: 'disconnected', revocationConfirmed: false });
});
it.each([new Uint8Array([255]), new TextEncoder().encode('x'.repeat(513))])('rejects invalid UTF-8 or oversized streamed responses', async (bytes) => {
    fetcher.mockResolvedValueOnce(new Response(bytes, { headers: { 'Content-Type': 'application/json' } }));
    await client.pair();
    expect(states.at(-1)).toEqual({ kind: 'incompatible', reason: 'schema' });
});
it('expires pairing within 60 seconds without another start or claim', async () => {
    fetcher.mockResolvedValueOnce(json({ version: 1, request_id: id, expires_in_ms: 60000 })).mockImplementation(async () => json({ version: 1, state: 'pending' }, 202));
    const p = client.pair();
    await vi.advanceTimersByTimeAsync(60000);
    await p;
    expect(states.at(-1)).toMatchObject({ kind: 'disconnected', reason: 'expired' });
    expect(fetcher.mock.calls.filter(c => c[0] === '/host/pair/claim')).toHaveLength(29);
});
it('pauses hidden polling, marks stale, expires absolutely and never reconnects', async () => {
    await paired();
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(15000);
    expect(states.at(-1)).toEqual({ kind: 'checking' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(585000);
    expect(states.at(-1)).toMatchObject({ kind: 'disconnected', reason: 'expired' });
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetcher).toHaveBeenCalledTimes(3);
});
it('pagehide and BFCache restoration clear credentials; disposal cannot be resurrected', async () => {
    await paired();
    win.dispatchEvent(new Event('pagehide'));
    expect(states.at(-1)).toEqual({ kind: 'unpaired' });
    win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    await client.checkStatus();
    expect(fetcher).toHaveBeenCalledTimes(3);
    client.dispose();
    await client.pair();
    expect(fetcher).toHaveBeenCalledTimes(3);
});
it('refuses a different origin without scanning or pairing', async () => {
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:5174' });
    await client.pair();
    expect(fetcher).not.toHaveBeenCalled();
    expect(states.at(-1)).toEqual({ kind: 'error', code: 'unavailable' });
});
it('aborts an unresponsive request at five seconds', async () => {
    fetcher.mockImplementation((_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    const p = client.pair();
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(states.at(-1)).toMatchObject({ kind: 'disconnected', reason: 'network' });
    expect(fetcher).toHaveBeenCalledTimes(1);
});

it('disconnect clears Connected immediately while revocation is still pending',async()=>{
 await paired();let resolve!:(r:Response)=>void;
 fetcher.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
 const pending=client.disconnect();expect(states.at(-1)).toMatchObject({kind:'disconnected',revocationConfirmed:false});
 await client.checkStatus();expect(fetcher).toHaveBeenCalledTimes(4);
 resolve(new Response(null,{status:204}));await pending;expect(states.at(-1)).toMatchObject({kind:'disconnected',revocationConfirmed:true});
});
it('does not continue status retries after the tab becomes hidden',async()=>{
 await paired();fetcher.mockRejectedValueOnce(new Error('offline'));const pending=client.checkStatus();
 await vi.advanceTimersByTimeAsync(0);doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));
 await vi.advanceTimersByTimeAsync(20000);await pending;expect(fetcher).toHaveBeenCalledTimes(4);expect(states.at(-1)).toMatchObject({kind:'disconnected',reason:'network'});
});
it.each([401,403,410,503])('rejects unknown error payloads even on HTTP %s',async code=>{
    fetcher.mockResolvedValueOnce(json({version:1,code:'unknown_code'},code));
    await client.pair();
    expect(states.at(-1)).toEqual({kind:'incompatible',reason:'schema'});
    expect(fetcher).toHaveBeenCalledTimes(1);
});

it('duplicate disconnect cannot abort pending revoke or overwrite its committed result', async () => {
    await paired();
    let finish!: (r: Response) => void;
    let signal: AbortSignal | undefined;
    fetcher.mockImplementationOnce((_url, init) => {signal = init?.signal ?? undefined; return new Promise(r => {finish = r;});});
    const first = client.disconnect();
    await client.disconnect();
    expect(signal?.aborted).toBe(false);
    finish(new Response(null, {status:204})); await first;
    await client.disconnect();
    expect(states.at(-1)).toMatchObject({revocationConfirmed:true});
    expect(fetcher).toHaveBeenCalledTimes(4);
});
it.each([401, 503])('revoke HTTP %s stays unconfirmed with no retry', async code => {
    await paired(); fetcher.mockResolvedValueOnce(json({version:1,code:code===401?'unauthorized':'agent_stopping'},code));
    await client.disconnect(); await client.disconnect();
    expect(states.at(-1)).toMatchObject({revocationConfirmed:false}); expect(fetcher).toHaveBeenCalledTimes(4);
});
it('disconnect after absolute expiry preserves expired state without claiming revocation', async () => {
    await paired(); doc.hidden=true; doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(600000); const expired=states.at(-1);
    expect(expired).toMatchObject({reason:'expired'}); await client.disconnect();
    expect(states.at(-1)).toEqual(expired); expect(fetcher).toHaveBeenCalledTimes(3);
});
it('revoke timeout aborts once and remains unconfirmed', async () => {
    await paired();fetcher.mockImplementationOnce((_url,init)=>new Promise((_r,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')))));
    const pending=client.disconnect();await vi.advanceTimersByTimeAsync(5000);await pending;
    expect(states.at(-1)).toMatchObject({revocationConfirmed:false});await vi.advanceTimersByTimeAsync(30000);expect(fetcher).toHaveBeenCalledTimes(4);
});
it.each(['pagehide','dispose'])('%s cancels revoke and ignores a late successful response', async action => {
    await paired();let finish!:(r:Response)=>void;let signal:AbortSignal|undefined;
    fetcher.mockImplementationOnce((_url,init)=>{signal=init?.signal??undefined;return new Promise(r=>{finish=r;});});
    const pending=client.disconnect(); if(action==='dispose')client.dispose();else win.dispatchEvent(new Event('pagehide'));
    expect(signal?.aborted).toBe(true);const count=states.length;
    finish(new Response(null,{status:204}));await pending;expect(states).toHaveLength(count);
});
