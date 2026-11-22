import { test, expect, type Page } from '@playwright/test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../../..');
const origin = 'http://127.0.0.1:5173';
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(check: () => boolean, ms = 15000) {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end)
            throw new Error('Test readiness deadline exceeded');
        await delay(20);
    }
}
class Host {
    child: ChildProcessWithoutNullStreams;
    output = '';
    constructor() {
        this.child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolve(root, 'apps/local-agent/scripts/notebook-host-console.ps1')], { windowsHide: true, stdio: 'pipe' });
        for (const stream of [this.child.stdout, this.child.stderr])
            stream.on('data', b => {
                if (this.output.length < 65536)
                    this.output += String(b);
            });
    }
    async ready() {
        await until(() => this.output.includes('notebook_host_ready') || this.child.exitCode !== null);
        if (this.child.exitCode !== null)
            throw new Error('Native console host failed: ' + this.output);
    }
    command(line: string) {
        this.child.stdin.write(line + '\n');
    }
    async stop() {
        if (this.child.exitCode === null) {
            this.command('stop');
            this.child.stdin.end();
            await until(() => this.child.exitCode !== null, 10000);
        }
        expect(this.child.exitCode).toBe(0);
        expect(this.output.includes('notebook_host_stopped')).toBe(true);
    }
}
let host: Host | undefined;
test.afterEach(async () => {
    if (host) {
        await host.stop();
        host = undefined;
    }
});
async function launch() {
    host = new Host();
    await host.ready();
    return host;
}
async function goHome(page: Page) {
    await page.getByRole('button', { name: 'Back to Home', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Research Home', exact: true })).toBeVisible();
}
async function open(page: Page) {
    await page.getByRole('button', { name: /^Local agent ·/ }).click();
}
async function connect(page: Page, h: Host) {
    await page.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
    const code = await page.getByTestId('pair-code').textContent();
    expect(code).toMatch(/^[a-f0-9]{32}$/);
    await until(() => h.output.includes(code!));
    expect(await page.getByTestId('agent-state').textContent()).not.toContain('Agent connected');
    h.command('approve ' + code);
    await expect(page.getByTestId('agent-state')).toContainText('Agent connected · Authenticated diagnostics');
}
async function records(page: Page) {
    return page.evaluate(() => new Promise<unknown[]>((resolve, reject) => {
        const r = indexedDB.open('research-notebooks');
        r.onerror = () => reject(new Error('db'));
        r.onsuccess = () => {
            const db = r.result;
            const tx = db.transaction('notebooks');
            const q = tx.objectStore('notebooks').getAll();
            q.onsuccess = () => resolve(q.result);
            tx.oncomplete = () => db.close();
        };
    }));
}
async function savedNote(page: Page, title: string) {
    await page.getByRole('button', { name: 'New notebook', exact: true }).click();
    await page.getByRole('textbox', { name: 'Notebook title' }).fill(title);
    await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
    await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Saved $x^2$');
    await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Saved locally');
}
async function exported(page: Page) {
    await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export saved notebooks', exact: true }).click();
    const d = await pending;
    const data = await readFile((await d.path())!);
    await page.getByRole('button', { name: 'Close backup', exact: true }).click();
    return data;
}
// Console output is public only. Request/response credentials remain in test memory;
// traces/screenshots/HAR/storageState are disabled and never serialized.
test('native consent, Close versus Cancel, authenticated status, revoke and no credential persistence', async ({ page, context }) => {
    const h = await launch();
    const posts: string[] = [];
    const secrets = new Set<string>();
    page.on('request', r => {
        if (r.method() === 'POST') {
            posts.push(new URL(r.url()).pathname);
            const secret = r.headers()['x-session-capability'];
            if (secret)
                secrets.add(secret);
            try {
                const body = JSON.parse(r.postData() ?? '{}');
                if (body.claim_secret)
                    secrets.add(body.claim_secret);
            }
            catch { /* status is text */
            }
        }
    });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('/');
    await open(page);
    expect(posts).toEqual([]);
    await page.getByRole('button', { name: 'Connect Local Agent', exact: true }).click();
    await expect(page.getByTestId('pair-code')).toBeVisible();
    const code = (await page.getByTestId('pair-code').textContent())!;
    await page.getByRole('button', { name: 'Close connection', exact: true }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await open(page);
    await expect(page.getByTestId('pair-code')).toHaveText(code);
    await page.getByRole('button', { name: 'Cancel pairing', exact: true }).click();
    await expect(page.getByTestId('agent-state')).toHaveText('Not paired');
    h.command('deny ' + code);
    await until(() => h.output.includes('console_command_accepted'));
    await connect(page, h);
    expect(posts.filter(p => p === '/probe').length).toBeGreaterThan(0);
    // Notebook changes must preserve the mounted client and its authenticated session.
    const starts = posts.filter(p => p === '/host/pair/start').length;
    await page.getByRole('button', { name: 'Close connection', exact: true }).click();
    for (let i = 0; i < 2; i++) {
        await page.getByRole('button', { name: 'New notebook', exact: true }).click();
        await expect(page.getByRole('status')).toContainText('Saved locally');
        await goHome(page);
    }
    await page.getByRole('button', { name: /Untitled notebook 1/ }).click();
    await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Untitled notebook 1');
    await goHome(page);
    await expect(page.getByRole('button', { name: 'Local agent · connected', exact: true })).toHaveCount(1);
    await open(page);
    await page.getByRole('button', { name: 'Check status', exact: true }).click();
    await expect(page.getByTestId('agent-state')).toContainText('Agent connected');
    expect(posts.filter(p => p === '/host/pair/start').length).toBe(starts);
    const persisted = await page.evaluate(async () => ({ local: { ...localStorage }, session: { ...sessionStorage }, cookies: document.cookie, databases: await indexedDB.databases(), dom: document.documentElement.outerHTML }));
    const stored = JSON.stringify({ persisted, records: await records(page), cookies: await context.cookies() });
    expect([...secrets].some(s => stored.includes(s) || h.output.includes(s) || page.url().includes(s))).toBe(false);
    await page.getByRole('button', { name: 'Disconnect agent', exact: true }).click();
    await expect(page.getByTestId('agent-state')).toContainText('Disconnected.');
    expect(await page.getByTestId('agent-state').textContent()).not.toContain('unconfirmed');
    const count = posts.length;
    await page.reload();
    await open(page);
    await expect(page.getByTestId('agent-state')).toHaveText('Not paired');
    expect(posts).toHaveLength(count);
    expect(errors).toEqual([]);
    // Desktop and responsive mobile keyboard dismissal are presentation-only, never another pairing.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(page.getByRole('button', { name: /^Local agent ·/ })).toBeFocused();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOpener = page.getByRole('button', { name: 'Open Local Agent connection', exact: true });
    await mobileOpener.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(mobileOpener).toBeFocused();
    expect(posts).toHaveLength(count);
});
test('restart invalidates credentials, unavailable status is truthful and unsaved drafts survive', async ({ page }) => {
    let h = await launch();
    await page.goto('/');
    await savedNote(page, 'Restart research');
    await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill('Unsaved surviving draft');
    const before = await records(page);
    // Refusing navigation that would discard unsaved edits preserves the draft in the editor.
    await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
    let declinedDiscard = false;
    page.once('dialog', async d => {
        declinedDiscard = true;
        await d.dismiss();
    });
    await page.getByRole('button', { name: 'New notebook', exact: true }).click();
    expect(declinedDiscard).toBe(true);
    await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toHaveValue('Unsaved surviving draft');
    // Returning to Home preserves the unsaved draft in controller state so Global tools remain accessible.
    await goHome(page);
    await expect(page.getByRole('button', { name: 'Resume notebook', exact: true })).toBeVisible();
    await open(page);
    await connect(page, h);
    await h.stop();
    host = undefined;
    await page.getByRole('button', { name: 'Check status', exact: true }).click();
    await expect(page.getByTestId('agent-state')).toContainText('did not respond');
    await page.getByRole('button', { name: 'Disconnect agent', exact: true }).click();
    await expect(page.getByTestId('agent-state')).toContainText('revocation could not be confirmed');
    h = await launch();
    await expect(page.getByTestId('agent-state')).not.toContainText('Agent connected');
    expect(h.output.includes('pairing_request')).toBe(false);
    await connect(page, h);
    await h.stop();
    host = undefined;
    h = await launch();
    await page.getByRole('button', { name: 'Check status', exact: true }).click();
    await expect(page.getByTestId('agent-state')).toContainText('Session expired');
    expect(h.output.includes('pairing_request')).toBe(false);
    await page.getByRole('button', { name: 'Close connection', exact: true }).click();
    await page.getByRole('button', { name: 'Resume notebook', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toHaveValue('Unsaved surviving draft');
    expect(await records(page)).toEqual(before);
});
test('foreign-origin browser cannot pair or preflight; port collision fails closed', async ({ page, context }) => {
    const h = await launch();
    const foreign = createServer((_q, r) => {
        r.setHeader('Content-Type', 'text/html');
        r.end('<!doctype html><title>Foreign origin test</title>');
    });
    await new Promise<void>((r, j) => {
        foreign.once('error', j);
        foreign.listen(5174, '127.0.0.1', r);
    });
    try {
        await page.goto('http://127.0.0.1:5174');
        const result = await page.evaluate(async () => {
            try {
                await fetch('http://127.0.0.1:5173/host/pair/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: 1, claim_secret: 'a'.repeat(64) }) });
                return true;
            }
            catch {
                return false;
            }
        });
        expect(result).toBe(false);
        expect(h.output.includes('pairing_request')).toBe(false);
        const response = await context.request.post(origin + '/host/pair/start', { headers: { Origin: 'null', 'Sec-Fetch-Site': 'same-origin' }, data: { version: 1, claim_secret: 'a'.repeat(64) } });
        expect(response.status()).toBe(403);
        expect(response.headers()['access-control-allow-origin']).toBeUndefined();
        const collision = new Host();
        await until(() => collision.child.exitCode !== null);
        expect(collision.child.exitCode).not.toBe(0);
        expect(collision.output.includes('notebook_host_ready')).toBe(false);
        expect(h.child.exitCode).toBeNull();
    }
    finally {
        await new Promise<void>(r => foreign.close(() => r()));
    }
});
test('same-origin Vite-to-Rust continuity and explicit other-origin backup copies', async ({ page, context }) => {
    // Existing Vite API is used only by this controlled test, never by the host.
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ root: resolve(root, 'apps/web'), server: { host: '127.0.0.1', port: 5173, strictPort: true } });
    await vite.listen();
    let backup: Buffer;
    let before: unknown[];
    try {
        await page.goto('/');
        await savedNote(page, 'Origin continuity');
        await goHome(page);
        backup = await exported(page);
        before = await records(page);
    }
    finally {
        await vite.close();
    }
    const h = await launch();
    await page.reload();
    expect(await records(page)).toEqual(before);
    await page.getByRole('button', { name: /Origin continuity/ }).click();
    await expect(page.locator('.katex')).toBeVisible();
    await goHome(page);
    const errors: string[] = [];
    page.on('console', m => {
        if (m.type() === 'error')
            errors.push(m.text());
    });
    const otherVite = await createViteServer({ root: resolve(root, 'apps/web'), server: { host: '127.0.0.1', port: 5174, strictPort: true } });
    await otherVite.listen();
    try {
        const other = await context.newPage();
        await other.goto('http://127.0.0.1:5174');
        expect(await records(other)).toEqual([]);
        await savedNote(other, 'Other origin');
        await goHome(other);
        const otherBefore = await records(other);
        const copy = await exported(other);
        await page.getByRole('button', { name: 'Backup and import', exact: true }).click();
        const picker = page.getByLabel('Import backup file', { exact: false });
        const choose = () => picker.setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: copy });
        await choose();
        await expect(page.getByRole('region', { name: 'Import preview' })).toBeVisible();
        await page.getByRole('button', { name: 'Cancel import', exact: true }).click();
        expect(await records(page)).toEqual(before);
        await choose();
        await page.getByRole('button', { name: 'Import selected copies', exact: true }).click();
        await expect(page.getByText('Imported 1 notebook copy.', { exact: false })).toBeVisible();
        const after = await records(page);
        expect(after).toHaveLength(2);
        expect(after).toEqual(expect.arrayContaining(before!));
        expect(await records(other)).toEqual(otherBefore);
        expect(JSON.stringify(after)).not.toContain((otherBefore[0] as {
            id: string;
        }).id);
        await page.getByRole('button', { name: 'Close backup', exact: true }).click();
        await page.reload();
        await page.getByRole('button', { name: /Other origin/ }).click();
        await expect(page.locator('.prose')).toContainText('Saved');
        expect(JSON.parse(backup!.toString()).notebooks).toHaveLength(1);
        expect(h.output.includes('pairing_request')).toBe(false);
        await other.close();
        expect(errors).toEqual([]);
    }
    finally {
        await otherVite.close();
    }
});

test('refresh and back navigation discard an active session without auto-reconnection',async({page})=>{
 const h=await launch();let starts=0;
 page.on('request',r=>{if(new URL(r.url()).pathname==='/host/pair/start')starts++;});
 await page.addInitScript(()=>{window.addEventListener('pageshow',e=>{Object.assign(window,{agentTestBFCache:e.persisted});});});
 await page.goto('/');await open(page);await connect(page,h);const before=starts;
 await page.reload();await open(page);await expect(page.getByTestId('agent-state')).toHaveText('Not paired');expect(starts).toBe(before);
 await connect(page,h);const second=starts;await page.goto('about:blank');await page.goBack();
 if(!await page.getByRole('dialog').isVisible())await open(page);
 await expect(page.getByTestId('agent-state')).toHaveText('Not paired');expect(starts).toBe(second);
 const restored=await page.evaluate(()=>Reflect.get(window,'agentTestBFCache') as boolean);
 console.log('Real browser BFCache restoration observed:',restored);
});

for (const delivery of ['delayed', 'lost'] as const) {
 test('revoke response '+delivery+' preserves truthful state without retry', async ({page}) => {
    const h=await launch();await page.goto('/');await open(page);await connect(page,h);
    let processed=false, count=0, oldToken='';let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    await page.route('**/host/session/revoke',async route=>{
        count++;oldToken=route.request().headers()['x-session-capability'];
        const headers=await route.request().allHeaders();
        const response=await route.fetch({headers:{...headers,origin,'sec-fetch-site':'same-origin'},maxRetries:0,maxRedirects:0,timeout:5000});
        // Do not attach headers, bodies or the capability to test output.
        expect(response.status()).toBe(204);processed=true;
        if(delivery==='lost'){await route.abort('failed');return;}
        await gate;await route.fulfill({response}).catch(()=>{});
    });
    await page.getByRole('button',{name:'Disconnect agent',exact:true}).click();
    await until(()=>processed,5000);
    // Actual Rust has revoked, independently of whether the browser receives its 204.
    const unauthorized=await page.evaluate(async token=>(await fetch('/probe',{method:'POST',headers:{'Content-Type':'text/plain','X-Session-Capability':token},body:'status'})).status,oldToken);
    oldToken='';expect(unauthorized).toBe(401);
    await page.getByRole('button',{name:'Disconnect agent',exact:true}).click();
    release();
    if(delivery==='delayed')await expect(page.getByTestId('agent-state')).toHaveText('Disconnected. Connect again when ready.');
    else await expect(page.getByTestId('agent-state')).toContainText('server-side revocation could not be confirmed');
    expect(count).toBe(1);
 });
}
