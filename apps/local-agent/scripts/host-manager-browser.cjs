// QA only. Run from host-manager-smoke.ps1 after owned-process readiness.
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require(require.resolve('@playwright/test', {
  paths: [path.resolve(__dirname, '../../web')],
}));

const origin = 'http://127.0.0.1:5173';
async function localNotebooks(page) {
  const snapshot = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('research-notebooks');
    // An absent database would otherwise be created by the inspection itself.
    request.onupgradeneeded = () => request.transaction.abort();
    request.onerror = () => reject(new Error('database unavailable'));
    request.onsuccess = () => {
      const db = request.result;
      if (db.version !== 3) { db.close(); reject(new Error('unexpected database version')); return; }
      const names = Array.from(db.objectStoreNames);
      const tx = db.transaction(names, 'readonly');
      const schema = {};
      const counts = {};
      let notebooks;
      for (const name of names) {
        const store = tx.objectStore(name);
        const indexes = Array.from(store.indexNames, key => {
          const index = store.index(key);
          return {name: key, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry};
        });
        schema[name] = {keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes};
        if (name === 'notebooks') {
          const read = store.getAll();
          read.onsuccess = () => { notebooks = read.result; };
        } else {
          const count = store.count();
          count.onsuccess = () => { counts[name] = count.result; };
        }
      }
      tx.oncomplete = () => { db.close(); resolve({schema, counts, notebooks}); };
      tx.onabort = () => { db.close(); reject(new Error('database read aborted')); };
    };
  }));
  const cloudId = {name: 'by_cloud_notebook_id', keyPath: 'cloudNotebookId', unique: true, multiEntry: false};
  assert.deepEqual(snapshot.schema, {
    notebooks: {keyPath: 'id', autoIncrement: false, indexes: []},
    cloud_links: {keyPath: 'localNotebookId', autoIncrement: false, indexes: [cloudId]},
    sync_outbox: {keyPath: 'clientOpId', autoIncrement: false, indexes: [
      {name: 'by_notebook_seq', keyPath: ['localNotebookId', 'localSeq'], unique: true, multiEntry: false},
    ]},
    bootstrap_attempts: {keyPath: 'localNotebookId', autoIncrement: false, indexes: [cloudId]},
  });
  assert.deepEqual(snapshot.counts, {cloud_links: 0, sync_outbox: 0, bootstrap_attempts: 0});
  return snapshot.notebooks;
}

function native(action, code) {
  const {spawn} = require('node:child_process');
  const helper = spawn('powershell.exe', ['-NoProfile', '-File', path.join(__dirname, 'host-manager-smoke.ps1'),
    '-ConsentAction', action, '-ManagerWindow', process.argv[2]], {windowsHide:true,
    timeout:action === 'Expiry' ? 68000 : 20000, stdio:['pipe','ignore','ignore']});
  helper.stdin.on('error', () => {});
  helper.stdin.end(code+'\n');
  return new Promise((resolve,reject) => {
    helper.on('error', reject);
    helper.on('exit', value => value === 0 ? resolve() : reject(new Error('Native '+action+' failed')));
  });
}

async function verify() {
  const browser = await chromium.launch({channel: 'chromium', timeout: 10000});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    let posts = 0;
    let external = 0;
    let errors = 0;
    page.on('pageerror', () => errors++);
    page.on('console', message => {
      if (message.type() === 'error' && !(message.location().url === origin+'/host/pair/claim' &&
          message.text().includes('410'))) errors++;
    });
    const loaded = new Set();
    page.on('response', response => {
      if (response.status() === 200 && response.url().startsWith(origin + '/assets/')) {
        loaded.add(response.request().resourceType());
      }
    });
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin !== origin) {
        external++;
        return route.abort();
      }
      if (route.request().method() === 'POST') posts++;
      return route.continue();
    });
    const index = await page.goto(origin);
    assert.equal(index.status(), 200);
    assert.equal(await page.title(), 'Sigmath Notebook');
    await page.getByRole('heading', {name: 'Research Home', exact: true}).waitFor();
    await page.waitForFunction(() => [...document.images].some(image =>
      image.getAttribute('src') === '/brand/sigmath-mark.webp' && image.naturalWidth === 1227));
    const open = page.getByRole('button', {name: /^Local agent ·/});
    await open.click();
    assert.equal(await page.getByTestId('agent-state').textContent(), 'Not paired');
    assert.equal(posts, 0);

    const response = (pathname,status) => page.waitForResponse(r => r.url()===origin+pathname && r.status()===status);
    const state = page.getByTestId('agent-state');
    async function start() {
      const pending=response('/host/pair/claim',202);
      await page.getByRole('button',{name:'Connect Local Agent',exact:true}).click();
      await pending;
      const code=await page.getByTestId('pair-code').textContent();
      assert.ok(/^[a-f0-9]{32}$/.test(code));
      assert.equal(await page.getByRole('button',{name:'Check status'}).isEnabled(),false);
      return code;
    }
    const cancel=page.getByRole('button',{name:'Cancel pairing'});
    const abandoned=await start();
    await cancel.click();
    await native('Approve',abandoned);
    await native('Expiry',abandoned);
    assert.equal(await state.textContent(),'Not paired');
    console.log('PASS native approval after local cancellation expired with controls disabled.');

    const code=await start();
    const claimed=response('/host/pair/claim',200), authenticated=response('/probe',200);
    await native('Approve',code);
    await claimed; await authenticated;
    await state.filter({hasText:'Agent connected · Authenticated diagnostics'}).waitFor();
    const revoked=response('/host/session/revoke',204);
    await page.getByRole('button',{name:'Disconnect agent',exact:true}).click();
    await revoked;
    const declined=await start();
    const refused=response('/host/pair/claim',410);
    await native('Deny',declined);
    assert.equal((await (await refused).json()).code,'pair_denied');
    await state.filter({hasText:'Pairing declined'}).waitFor();
    console.log('PASS real native Approve and Deny, matching browser claim, authenticated status and revoke.');

    const last=await start();
    // Hold the next real claim at the browser network boundary. Cancel after
    // native approval but before delivery. Never store or log its contents.
    let held;
    const pattern='**/host/pair/claim';
    await page.route(pattern, route => { held=route; });
    await native('Approve',last);
    await cancel.click();
    if (held) await held.abort().catch(()=>{});
    await page.unroute(pattern);
    assert.equal(await state.textContent(),'Not paired');
    const before = posts;
    await page.reload();
    await open.click();
    assert.equal(await page.getByTestId('agent-state').textContent(), 'Not paired');
    assert.equal(posts, before);
    await page.getByRole('button', {name: 'Close connection', exact: true}).click();
    await page.getByRole('button', {name: 'New notebook', exact: true}).click();
    await page.getByRole('button', {name: /Switch or rename notebook: Untitled notebook 1/}).waitFor();
    await page.getByRole('button', {name: '＋ Add Markdown cell', exact: true}).click();
    await page.getByRole('textbox', {name: 'Markdown source 1', exact: true}).fill('$$\nx^2+1\n$$');
    await page.getByRole('button', {name: 'Save notebook', exact: true}).click();
    await page.getByRole('status').filter({hasText: 'Saved locally'}).waitFor();
    // Compare the complete persisted records in this disposable guest profile.
    // Only the disposable guest profile is accessed. Records stay out of QA logs.
    const saved = await localNotebooks(page);
    assert.equal(saved.length, 1);
    const editorRefresh = await page.reload();
    assert.equal(editorRefresh.status(), 200);
    await page.getByRole('button', {name: /Switch or rename notebook: Untitled notebook 1/}).waitFor();
    const math = page.locator('.katex-display .katex');
    await math.locator('.katex-html').waitFor();
    assert.equal(await math.locator('annotation').textContent(), 'x^2+1');
    assert.equal(await math.evaluate(async node => {
      await document.fonts.ready;
      return getComputedStyle(node.parentElement).display === 'block' && node.getBoundingClientRect().height > 0;
    }), true);
    assert.ok(loaded.has('stylesheet') && loaded.has('script') && loaded.has('font'));
    assert.deepEqual(await localNotebooks(page), saved);
    const editor = page.url();
    for (const url of [editor + '/settings', origin + '/library', origin + '/settings']) {
      const response = await page.goto(url);
      assert.equal(response.status(), 200);
      await page.getByRole('button', {name: 'Sigmath Notebook — Research Home'}).waitFor();
      if (url === editor + '/settings') await page.getByRole('heading', {name: 'Cloud Synchronization'}).waitFor();
    }
    await page.goto(origin);
    await page.getByRole('heading', {name: 'Research Home', exact: true}).waitFor();
    assert.deepEqual(await localNotebooks(page), saved);
    assert.equal(posts, before);
    assert.equal(external, 0);
    assert.equal(errors, 0);
    console.log('PASS managed Chromium: IndexedDB v3 schema and notebook continuity, zero links/outbox/bootstrap attempts; brand, CSS, JS, fonts, display math, canonical routes, explicit sync UI, native consent; zero unexpected console errors or external requests.');
  } finally {
    await browser.close();
  }
}
// Never print a DOM snapshot, request payload, pairing code, headers or profile.
verify().catch(() => { console.error('Managed browser verification failed.'); process.exitCode = 1; });
