// QA only. Run from host-manager-smoke.ps1 after owned-process readiness.
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require(require.resolve('@playwright/test', {
  paths: [path.resolve(__dirname, '../../web')],
}));

const origin = 'http://127.0.0.1:5173';
async function verify() {
  const browser = await chromium.launch({channel: 'chromium', timeout: 10000});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    let posts = 0;
    let external = 0;
    let errors = 0;
    page.on('pageerror', () => errors++);
    page.on('console', message => { if (message.type() === 'error') errors++; });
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

    const pending = page.waitForResponse(response =>
      response.url() === origin + '/host/pair/claim' && response.status() === 202);
    await page.getByRole('button', {name: 'Connect Local Agent', exact: true}).click();
    await pending;
    assert.match(await page.getByTestId('pair-code').textContent(), /^[a-f0-9]{32}$/);
    assert.equal(await page.getByRole('button', {name: 'Check status'}).isEnabled(), false);
    await page.getByRole('button', {name: 'Cancel pairing'}).click();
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
    const records = () => page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('research-notebooks');
      request.onerror = () => reject(new Error('open'));
      request.onsuccess = () => {
        const db = request.result;
        if (db.version !== 2) { db.close(); reject(new Error('unexpected database version')); return; }
        const tx = db.transaction('notebooks');
        const all = tx.objectStore('notebooks').getAll();
        tx.oncomplete = () => { db.close(); resolve(all.result); };
        tx.onabort = () => { db.close(); reject(new Error('read')); };
      };
    }));
    const saved = await records();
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
    assert.deepEqual(await records(), saved);
    const editor = page.url();
    for (const url of [editor + '/settings', origin + '/library', origin + '/settings']) {
      const response = await page.goto(url);
      assert.equal(response.status(), 200);
      await page.getByRole('button', {name: 'Sigmath Notebook — Research Home'}).waitFor();
      if (url === editor + '/settings') await page.getByRole('heading', {name: 'Cloud Synchronization'}).waitFor();
    }
    await page.goto(origin);
    await page.getByRole('heading', {name: 'Research Home', exact: true}).waitFor();
    assert.deepEqual(await records(), saved);
    assert.equal(posts, before);
    assert.equal(external, 0);
    assert.equal(errors, 0);
    console.log('PASS managed Chromium: brand, CSS, JS, fonts, display math, v2 notebook continuity, canonical routes, explicit sync UI, manual pairing pending; zero console errors or external requests.');
  } finally {
    await browser.close();
  }
}
// Never print a DOM snapshot, request payload, pairing code, headers or profile.
verify().catch(() => { console.error('Managed browser verification failed.'); process.exitCode = 1; });
