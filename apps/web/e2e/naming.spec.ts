import {test, expect, type Page} from '@playwright/test';
import type {Notebook} from '../src/storage';

async function records(page: Page): Promise<Notebook[]> {
  return page.evaluate(async () => {
    const path = '/src/storage.ts';
    const {list} = await import(path) as typeof import('../src/storage');
    return (await list()).notebooks;
  });
}
async function createNotebook(page: Page, title: string) {
  const directBtn = page.getByRole('button', { name: 'New notebook', exact: true });
  if (await directBtn.isVisible().catch(() => false)) {
    await directBtn.click();
  } else {
    await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
    await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  }
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(title);
}

test('first, consecutive and rapid creation persist across reload without changing older records', async ({page}) => {
  await page.goto('/');
  await createNotebook(page, 'Untitled notebook 1');
  await createNotebook(page, 'Untitled notebook 2');
  // Rapid 8x click on Home New notebook button must create exactly one numbered notebook.
  await page.getByRole('button', { name: 'Back to Home', exact: true }).click();
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('New notebook'))!;
    for (let i = 0; i < 8; i++) button.click();
  });
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await expect(page.getByRole('textbox', {name:'Notebook title'})).toHaveValue('Untitled notebook 3');
  const before = await records(page);
  expect(before).toHaveLength(3);
  await page.reload();
  expect(await records(page)).toEqual(before);
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('option', { name: /Untitled notebook 2/ }).click();
  await expect(page.getByRole('textbox', {name:'Notebook title'})).toHaveValue('Untitled notebook 2');
  await createNotebook(page, 'Untitled notebook 4');
  expect((await records(page)).filter(n => before.some(old => old.id === n.id))).toEqual(before);
});

test('fresh storage wins over a stale library and legacy, custom and duplicate titles remain unchanged', async ({page}) => {
  await page.goto('/');
  await expect(page.getByRole('button', {name:'New notebook', exact:true})).toBeEnabled();
  await page.evaluate(async () => {
    const path = '/src/storage.ts';
    const {create, insertCopies} = await import(path) as typeof import('../src/storage');
    await insertCopies(['Untitled notebook', 'My custom title  ', 'Untitled notebook 1', 'Untitled notebook 1', 'Untitled notebook 3', 'Untitled notebook 01'].map((title, i) => ({
      ...create(), id:`existing-${i}`, updated:`2026-11-15T00:00:0${i}.000Z`, title, cells:[{id:crypto.randomUUID(), type:'markdown', source:'Preserve $x^2$', order:0}],
    })));
  });
  const before = await records(page);
  await createNotebook(page, 'Untitled notebook 2');
  expect((await records(page)).filter(n => before.some(old => old.id === n.id))).toEqual(before);
  const exported = await page.evaluate(async () => {
    const path = '/src/application/backup.ts';
    const {prepareExport} = await import(path) as typeof import('../src/application/backup');
    return JSON.parse(await prepareExport(new Date('2026-11-15'))).notebooks as Notebook[];
  });
  // Library order is newest-first; backup order is ID-first. Compare full records by ID.
  const byId = (a: Notebook, b: Notebook) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  expect(exported.filter(n => before.some(old => old.id === n.id)).sort(byId)).toEqual([...before].sort(byId));
  await page.getByRole('textbox', {name:'Notebook title'}).fill('My custom title  ');
  await page.getByRole('button', {name:'Save notebook', exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await page.reload();
  expect((await records(page)).filter(n => n.title === 'My custom title  ')).toHaveLength(2);
});

test('confirmed imports reserve exact titles and deletion reuses a gap without renumbering survivors', async ({page}) => {
  await page.goto('/');
  const originals = ['Untitled notebook 1', 'Untitled notebook 3', 'Imported title'].map((title, i) => ({
    id:`original-${i}`, schema:1, title, created:'2026-11-15', updated:'2026-11-15', revision:1, cells:[],
  }));
  const text = JSON.stringify({format:'mathematical-research-notebook-backup', version:1, exportedAt:'2026-11-15', notebooks:originals});
  await page.getByRole('button', {name:'Backup and import', exact:true}).click();
  await page.getByLabel('Import backup file', {exact:false}).setInputFiles({name:'titles.json', mimeType:'application/json', buffer:Buffer.from(text)});
  await expect(page.getByRole('region', {name:'Import preview'})).toContainText('Untitled notebook 1');
  await page.getByRole('button', {name:'Import selected copies', exact:true}).click();
  await expect(page.getByText('Imported 3 notebook copies.', {exact:false})).toBeVisible();
  await page.getByRole('button', {name:'Close backup', exact:true}).click();
  const imported = await records(page);
  expect(imported.map(n => n.title).sort()).toEqual(originals.map(n => n.title).sort());
  expect(imported.every(n => !originals.some(old => old.id === n.id))).toBe(true);
  await createNotebook(page, 'Untitled notebook 2');
  const deleted = (await records(page)).find(n => n.title === 'Untitled notebook 2')!;
  // No notebook-delete UI exists; remove only this isolated test record.
  await page.evaluate(async id => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('research-notebooks', 1);
      r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('notebooks', 'readwrite');
        tx.objectStore('notebooks').delete(id);
        tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, deleted.id);
  await createNotebook(page, 'Untitled notebook 2');
  const after = await records(page);
  expect(after.find(n => n.title === 'Untitled notebook 2')!.id).not.toBe(deleted.id);
  expect(after.filter(n => imported.some(old => old.id === n.id))).toEqual(imported);
});

test('two browser tabs allocate distinct titles through serialized IndexedDB creation', async ({page, context}) => {
  const other = await context.newPage();
  await Promise.all([page.goto('/'), other.goto('/')]);
  await Promise.all([page, other].map(tab => tab.getByRole('button', {name:'New notebook', exact:true}).click()));
  for (const tab of [page, other]) await expect(tab.getByRole('status')).toContainText('Saved locally');
  const saved = await records(page);
  expect(saved.map(n => n.title).sort()).toEqual(['Untitled notebook 1', 'Untitled notebook 2']);
  expect(new Set(saved.map(n => n.id)).size).toBe(2);
  expect(await records(other)).toEqual(saved);
  await other.close();
});

test('failed creation retains its draft and explicit save recovers without consuming a number', async ({page}) => {
  await page.goto('/');
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function () {
      IDBObjectStore.prototype.add = original;
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await page.getByRole('button', {name:'New notebook', exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Notebook creation failed');
  await expect(page.getByRole('textbox', {name:'Notebook title'})).toHaveValue('Untitled notebook 1');
  expect(await records(page)).toEqual([]);
  await page.getByRole('button', {name:'Save notebook', exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Saved locally');
  await createNotebook(page, 'Untitled notebook 2');
  expect((await records(page)).map(n => n.title).sort()).toEqual(['Untitled notebook 1', 'Untitled notebook 2']);
});
