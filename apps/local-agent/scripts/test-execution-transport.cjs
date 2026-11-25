// Interactive Windows QA. Only the fixed local samples below are submitted for approval.
const { spawn, execFileSync } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(require.resolve('@playwright/test', { paths: [path.resolve(__dirname, '../../web')] }));
const agent = path.resolve(__dirname, '..');
const origin = 'http://127.0.0.1:5173';
const base = '/host/execution/python/';
const sha = s => createHash('sha256').update(s).digest('hex');
const nonce = () => randomBytes(16).toString('hex');
const delay = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 10000) { const end = Date.now() + ms; do {
    const value = await fn();
    if (value)
        return value;
    await delay(50);
} while (Date.now() < end); throw Error('QA deadline'); }
async function main() {
    const browser = await chromium.launch({ channel: 'chromium' });
    const page = await browser.newPage();
    const host = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; Add-Type -Path './apps/local-agent/scripts/NotebookHostConsole.cs'; exit [NotebookHostConsole]::Run((Resolve-Path './apps/local-agent/target/transport/release/sigmath-python-host.exe').Path)"], { windowsHide: true });
    let ready = false, hostKilled = false, log = '', token, epoch;
    const handles = () => Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id (Get-CimInstance Win32_Process -Filter \"ParentProcessId=${host.pid} AND Name='sigmath-python-host.exe'\").ProcessId).HandleCount`], { encoding: 'utf8', windowsHide: true }).trim());
    let warmHandles;
    host.stdout.on('data', b => { log = (log + b).slice(-4096); ready ||= log.includes('notebook_host_ready'); });
    host.stderr.resume();
    async function post(url, body, cap = token) {
        return page.evaluate(async ({ url, body, cap }) => {
            const headers = { 'Content-Type': 'application/json' };
            if (cap)
                headers['X-Session-Capability'] = cap;
            const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', cache: 'no-store' });
            return [r.status, await r.json()];
        }, { url, body, cap });
    }
    const source = 'print(10 + 20)';
    const prep = (src = source) => ({ version: 1, host_epoch: epoch, request_id: nonce(), notebook_id: 'demo', notebook_revision: 1, cell_id: 'cell_1', source: src, source_sha256: sha(src) });
    const key = i => ({ version: 1, host_epoch: epoch, request_id: i.request_id });
    async function status(i) { const [code, r] = await post(base + 'status', key(i)); assert.equal(code, 200); return r; }
    async function terminal(i, ms) { return until(async () => { const r = await status(i); return !['running', 'cancel_requested', 'awaiting_review'].includes(r.state) && r; }, ms); }
    async function submit(i) { assert.equal((await post(base + 'prepare', i))[0], 202); }
    async function pair() { const secret = nonce() + nonce(); const [sc, start] = await post('/host/pair/start', { version: 1, claim_secret: secret }); assert.equal(sc, 200); host.stdin.write('approve ' + start.request_id + '\n'); await until(async () => { const [code, r] = await post('/host/pair/claim', { version: 1, claim_secret: secret, request_id: start.request_id }); if (code === 200) {
        token = r.capability;
        return true;
    } assert.equal(code, 202); }); }
    const target = path.join(agent, 'target');
    const stages = () => fs.readdirSync(target).filter(x => /^review-[0-9a-f]{32}\.py$/.test(x)).sort();
    const before = stages();
    try {
        await until(() => ready);
        await page.goto(origin);
        await pair();
        const caps = '/host/execution/capabilities';
        const [c, cap] = await post(caps, { version: 1 });
        assert.equal(c, 200);
        assert.equal(cap.python_available, true);
        epoch = cap.host_epoch;
        if(process.argv[2]==='--lean'){
            await require('./test-lean-transport.cjs')({post,prep,key,pair,host,until,epoch});
            return;
        }
        assert.equal((await post(caps, { version: 1 }, nonce() + nonce()))[0], 401);
        const wrongOrigin = await page.request.post(origin + caps, { headers: { Origin: 'http://example.invalid', 'Sec-Fetch-Site': 'same-origin' }, data: { version: 1 } });
        assert.equal(wrongOrigin.status(), 403);
        assert.equal((await post(base + 'prepare', { ...prep(), host_epoch: nonce() }))[0], 409);
        assert.equal((await post(base + 'prepare', { ...prep(), source_sha256: '0'.repeat(64) }))[0], 400);
        const invalid = [{ ...prep(), source: 'x'.repeat(8193) }, { ...prep(), source: '\uD800' }, { ...prep(), extra: 1 }, { ...prep(), notebook_revision: 0 }];
        for (const body of invalid)
            assert.equal((await post(base + 'prepare', body))[0], 400);
        const i = prep();
        await submit(i);
        assert.equal((await post(base + 'prepare', i))[0], 409);
        assert.equal((await post(base + 'prepare', prep()))[0], 409);
        assert.equal((await post(base + 'cancel', key(i)))[0], 200);
        assert.equal((await terminal(i)).state, 'cancelled');
        await pair();
        assert.equal((await post(base + 'status', key(i)))[0], 404);
        assert.equal((await post(base + 'cancel', key(i)))[0], 404);
        console.log('PASS authentication, epoch, digest, duplicate, busy, pending cancellation, foreign session');
        const tree = "import subprocess, sys, time\nsubprocess.Popen([sys.executable,'-I','-S','-c','import time; time.sleep(20)'])\ntime.sleep(20)";
        for (const [src, action, state] of [[source, 'deny', 'denied'], [source, 'run', 'completed'], [source, 'run', 'completed'], [source, 'run', 'completed'], ["raise ValueError('fixed-test')", 'run', 'python_error'], ['if :', 'run', 'python_error'], ['import time\nwhile True: time.sleep(1)', 'run', 'timed_out'], ["print('x'*200000)", 'run', 'output_limit'], [tree, 'cancelTree', 'cancelled'], [tree, 'deathTree', null]]) {
            if (action === 'deathTree') {
                const exp = prep();
                await submit(exp);
                const expired = await terminal(exp, 66000);
                assert.equal(expired.state, 'cancelled');
                assert.equal(expired.reason, 'review_expired');
                console.log('PASS pending review expiry');
            }
            const i = prep(src);
            await submit(i);
            const w = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'test-transport-window.ps1'), host.pid, i.request_id, i.source_sha256, action], { windowsHide: true });
            let observed = '';
            w.stdout.on('data', b => observed += b);
            w.stderr.pipe(process.stderr);
            const exited = new Promise(resolve => w.once('exit', resolve));
            if (action === 'cancelTree') {
                await until(() => observed.includes('tree-ready'));
                assert.equal((await post(base + 'cancel', key(i)))[0], 200);
            }
            assert.equal(await exited, 0);
            if (!state) {
                hostKilled = true;
                const leftover = stages().filter(x => !before.includes(x));
                assert.equal(leftover.length, 1);
                const dir = path.join(target, leftover[0]);
                assert.equal(fs.existsSync(path.join(dir, 'source.py')), false);
                fs.rmdirSync(path.join(dir, 'work'));
                fs.rmdirSync(dir);
                console.log('PASS host death, both process handles signalled');
                break;
            }
            const r = await terminal(i);
            assert.equal(r.state, state);
            assert.equal(r.request_id, i.request_id);
            assert.equal(r.source_sha256, i.source_sha256);
            assert.deepEqual((await post(base + 'cancel', key(i)))[1], r);
            if (action !== 'deny') {
                assert.equal(r.cleanup_confirmed, true);
                assert.equal(r.pipes_closed, true);
            }
            if (state === 'completed') {
                assert.equal(r.stdout.data, '30\r\n');
                assert.equal(r.exit_code, 0);
                console.log(JSON.stringify(r));
                const n = handles();
                assert.ok(n > 0);
                if (warmHandles !== undefined)
                    assert.ok(n <= warmHandles + 2);
                else
                    warmHandles = n;
                console.log('quiescent handles ' + n);
            }
            if (src.startsWith('raise'))
                assert.match(r.stderr.data, /ValueError: fixed-test/);
            if (src === 'if :')
                assert.match(r.stderr.data, /SyntaxError/);
            if (state === 'output_limit')
                assert.equal(r.stdout.data.length, 65536);
            assert.deepEqual(stages(), before);
            console.log('PASS ' + state);
        }
    }
    finally {
        if (host.exitCode === null) {
            if (!hostKilled)
                host.stdin.end('stop\n');
            await until(() => host.exitCode !== null);
        }
        await browser.close();
    }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
