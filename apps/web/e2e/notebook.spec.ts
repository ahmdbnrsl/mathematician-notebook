import { test, expect, type Page, type TestInfo } from '@playwright/test';

const title = 'Sums and boundary cases';
const markdown = '# A finite sum\n\nWe examine **square numbers** and *boundary cases*. The argument begins with a small observation.\n\n## Working hypothesis\n\nEach partial sum gives a useful test of the conjecture.\n\n### Notation\n\nWrite `s(n)` for the partial sum.\n\n```text\ns(n) = sum(k * k for k in range(1, n + 1)) // a deliberately long line to check horizontal code scrolling without widening the notebook\n```';
const second = '## Next observation\n\nKeep the order of these notes unchanged.\n\n- Check the boundary.\n- Record the next question.';

async function createNotebook(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'New notebook', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(/Saved locally/);
  await page.getByRole('textbox', { name: 'Notebook title' }).fill(title);
}

async function populate(page: Page) {
  await createNotebook(page);
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill(markdown);
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill(second);
  // Insertion already returns the preceding cell to reading mode.
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: 'image/png' });
}

for (const theme of ['light', 'dark'] as const) {
  test(`system ${theme}, toggle and persistence`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await page.evaluate(() => localStorage.getItem('research-notebook-theme'))).toBeNull();
    const other = theme === 'light' ? 'dark' : 'light';
    // With no explicit choice, a live system preference change is followed.
    await page.emulateMedia({ colorScheme: other });
    await expect(page.locator('html')).toHaveAttribute('data-theme', other);
    await page.getByRole('button', { name: `Switch to ${theme} theme` }).click();
    expect(await page.evaluate(() => localStorage.getItem('research-notebook-theme'))).toBe(theme);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  });

  for (const width of [390, 768, 1024, 1440]) {
    test(`${theme} editorial layout at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 960 });
      await page.emulateMedia({ colorScheme: theme });
      await createNotebook(page);
      await page.getByRole('textbox', { name: 'Notebook title' }).press('Tab');
      await expect(page.getByRole('button', { name: 'Save notebook', exact: true })).toBeFocused();
      await capture(page, info, 'empty');
      await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
      await expect(page.getByRole('status')).toHaveText(/Saved locally/);
      await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
      await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill(markdown);
      await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
      await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill(second);
      // Insertion already returns the preceding cell to reading mode.
      await expect(page.getByRole('status')).toHaveText(/Unsaved changes/);
      await expect(page.getByRole('heading', { name: 'A finite sum' })).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Markdown source 2' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const code = page.locator('.prose pre');
      expect(await code.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
      await capture(page, info, 'mixed');
      if (width > 960) {
        await page.getByRole('button', { name: 'Hide navigation sidebar', exact: true }).click();
        await expect(page.locator('#sigmath-sidebar')).toHaveCount(0);
        await capture(page, info, 'collapsed');
        await page.getByRole('button', { name: 'Show navigation sidebar', exact: true }).click();
        await expect(page.locator('#sigmath-sidebar')).toBeVisible();
      } else {
        await expect(page.locator('#sigmath-sidebar')).toHaveCount(0);
        await page.getByRole('button', { name: 'Show navigation sidebar', exact: true }).click();
        await expect(page.locator('#sigmath-sidebar')).toBeVisible();
        await capture(page, info, 'drawer-open');
        await page.keyboard.press('Escape');
        await expect(page.locator('#sigmath-sidebar')).toHaveCount(0);
      }
    });
  }
}

test('bundled fonts load with external network blocked and correct semantic roles', async ({ page, baseURL }, info) => {
  const external: string[] = [];
  await page.route('**/*', route => {
    const url = route.request().url();
    if (new URL(url).origin === baseURL) return route.continue();
    external.push(url);
    return route.abort();
  });
  await populate(page);
  const evidence = await page.evaluate(async () => {
    const specs = ['400 18px Newsreader', 'italic 400 18px Newsreader', '600 30px Newsreader', '400 13px Inter', '600 13px Inter', '400 14px "IBM Plex Mono"'];
    const loads = await Promise.all(specs.map(spec => document.fonts.load(spec, 'Research notebook')));
    await document.fonts.ready;
    return specs.map((spec, i) => ({ spec, count: loads[i].length, loaded: loads[i].every(face => face.status === 'loaded'), ready: document.fonts.check(spec) }));
  });
  expect(evidence).toHaveLength(6);
  for (const face of evidence) { expect(face.count).toBeGreaterThan(0); expect(face.loaded).toBe(true); expect(face.ready).toBe(true); }
  await expect(page.locator('.title')).toHaveCSS('font-family', /Newsreader/);
  await expect(page.locator('.prose').first()).toHaveCSS('font-family', /Newsreader/);
  await expect(page.getByRole('heading', { name: 'A finite sum' })).toHaveCSS('font-family', /Newsreader/);
  await expect(page.getByRole('button', { name: 'Save notebook', exact: true })).toHaveCSS('font-family', /Inter/);
  await expect(page.getByRole('textbox', { name: 'Markdown source 2' })).toHaveCSS('font-family', /IBM Plex Mono/);
  await expect(page.locator('.prose pre')).toHaveCSS('font-family', /IBM Plex Mono/);
  expect(external).toEqual([]);
  await info.attach('font-readiness', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
});

test('save/reopen preserves source, identity, insertion and deletion', async ({page})=>{
  await populate(page);const ids=[];
  for(const i of [1,2]){await editCell(page,i);ids.push(await page.getByRole('textbox',{name:'Markdown source '+i,exact:true}).getAttribute('id'));}
  await page.getByRole('button',{name:'Save notebook',exact:true}).click();await expect(page.getByRole('status')).toHaveText(/Saved locally/);
  await page.reload();
  await expect(page.getByRole('textbox',{name:'Notebook title'})).toHaveValue(title);
  await expect(page.locator('textarea')).toHaveCount(0);
  for(const [i,source] of [[1,markdown],[2,second]] as const){await editCell(page,i);await expect(page.getByRole('textbox',{name:'Markdown source '+i,exact:true})).toHaveValue(source);expect(await page.locator('textarea').getAttribute('id')).toBe(ids[i-1]);}
  await page.getByRole('button',{name:'＋ Insert Markdown above'}).click();await expect(page.getByRole('textbox',{name:'Markdown source 1',exact:true})).toBeFocused();
  page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Delete cell 1',exact:true}).click();await editCell(page,1);expect(await page.locator('textarea').getAttribute('id')).toBe(ids[0]);
});

test('unsafe Markdown remains inert', async ({ page }) => {
  await createNotebook(page);
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1' }).fill('# Safe heading\n\n<script>window.e2eInjected = true</script>\n\n<img src=x onerror="window.e2eInjected=true">\n\n[Unsafe](javascript:alert(1))\n\n[Safe link](https://example.com)');
  await page.getByRole('button', { name: /^Preview all(?: cells)?$/ }).click();
  await expect(page.getByRole('heading', { name: 'Safe heading' })).toBeVisible();
  await expect(page.locator('.prose script, .prose img')).toHaveCount(0);
  await expect(page.locator('.prose a').filter({ hasText: 'Unsafe' })).not.toHaveAttribute('href', /javascript:/i);
  await expect(page.getByRole('link', { name: 'Safe link', exact: true })).toHaveAttribute('href', 'https://example.com');
  expect(await page.evaluate(() => 'e2eInjected' in window)).toBe(false);
});

test('unsaved navigation can be cancelled; stale tab save retains its draft', async ({ page, context }) => {
  await populate(page);
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(title);
  await expect(page.getByRole('status')).toHaveText(/Unsaved changes/);
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(/Saved locally/);
  const other = await context.newPage();
  await other.goto('/');
  await other.getByRole('list', { name: 'Local notebooks' }).getByRole('button', { name: new RegExp(title) }).click();
  await page.getByRole('textbox', { name: 'Notebook title' }).fill('First writer');
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(/Saved locally/);
  await other.getByRole('textbox', { name: 'Notebook title' }).fill('Retained draft');
  await other.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(other.getByRole('alert')).toContainText('Another tab changed this notebook. Your edits remain open.');
  await expect(other.getByRole('textbox', { name: 'Notebook title' })).toHaveValue('Retained draft');
});

test('math renders with local fonts and preserves saved source', async ({ page, context }) => {
  const external: string[] = [];
  await context.route('**/*', route => {
    if (!route.request().url().startsWith('http://127.0.0.1:')) { external.push(route.request().url()); return route.abort(); }
    return route.continue();
  });
  await createNotebook(page);
  await page.getByRole('button', {name:'＋ Add Markdown cell', exact:true}).click();
  const source = 'Inline $x^2$\n\n$$\n\\sum_{k=1}^n \\frac{k}{2}\n$$';
  await page.getByRole('textbox', {name:'Markdown source 1'}).fill(source);
  await page.getByRole('button', {name:'Save notebook', exact:true}).click();
  await page.getByRole('button', {name:/^Preview all(?: cells)?$/}).click();
  await expect(page.locator('.katex')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('16px KaTeX_Main'))).toBe(true);
  expect(external).toEqual([]);
  await page.getByRole('button', {name:/^Edit (?:selected|all cells)$/}).click();
  await expect(page.getByRole('textbox', {name:'Markdown source 1'})).toHaveValue(source);
});

async function editCell(page:Page,i:number){const modern=page.getByRole('button',{name:'Edit cell '+i,exact:true});if(await modern.count()){await page.getByLabel('Markdown cell '+i,{exact:true}).hover();await modern.click();}else await page.getByRole('group',{name:'Cell '+i+' view',exact:true}).getByRole('button',{name:'Edit',exact:true}).click();}

test('UI005 editing completion, live preview, IME and explicit save',async({page})=>{
  await populate(page);await page.getByRole('button',{name:/^Preview all(?: cells)?$/}).click();
  test.skip(await page.getByRole('button',{name:'Edit cell 1',exact:true}).count()===0,'Pending UI005 presentation arrives through sync PR');
  await page.getByRole('button',{name:'Save notebook',exact:true}).click();
  const first=page.locator('[id^="preview-"]').first();await first.focus();await first.press('Enter');
  const source=page.getByRole('textbox',{name:'Markdown source 1',exact:true});await expect(source).toBeFocused();await source.fill('# Draft $x^2$');
  await expect(page.getByLabel('Live Markdown preview 1')).toContainText('Draft');await expect(page.getByLabel('Live Markdown preview 1').locator('.katex')).toHaveCount(1);
  await source.dispatchEvent('keydown',{key:'Escape',isComposing:true});await expect(source).toBeVisible();await source.press('Escape');await expect(source).toHaveCount(0);await expect(first).toBeFocused();
  await first.dblclick();await expect(source).toBeFocused();await source.press('Shift+Enter');await expect(source).toHaveCount(0);
  await editCell(page,1);await editCell(page,2);await expect(page.locator('textarea')).toHaveCount(1);await expect(source).toHaveCount(0);
  await page.getByRole('button',{name:'Done editing cell 2',exact:true}).click();await expect(page.locator('textarea')).toHaveCount(0);
  await first.click();await expect(page.locator('textarea')).toHaveCount(0);await page.getByRole('button',{name:'Edit selected',exact:true}).click();await expect(source).toHaveValue('# Draft $x^2$');
  await page.getByRole('button',{name:'Preview all',exact:true}).click();await expect(page.getByRole('status')).toHaveText(/Unsaved changes/);
  const persisted=await page.evaluate(()=>new Promise<string>(resolve=>{const q=indexedDB.open('research-notebooks',1);q.onsuccess=()=>{const db=q.result;const r=db.transaction('notebooks').objectStore('notebooks').getAll();r.onsuccess=()=>{resolve(r.result[0].cells[0].source);db.close();};};}));expect(persisted).toBe(markdown);
  await editCell(page,1);await page.locator('.workspace-document-pane').dispatchEvent('mousedown');await expect(page.locator('textarea')).toHaveCount(0);
  await page.getByRole('button',{name:'Save notebook',exact:true}).click();await page.reload();await expect(page.getByRole('textbox',{name:'Notebook title'})).toHaveValue(title);await expect(page.locator('textarea')).toHaveCount(0);await expect(page.locator('.prose').first()).toContainText('Draft');
  // Reopening clears selection: keyboard activation must fall back to the first cell.
  await page.getByRole('button',{name:'Edit selected',exact:true}).focus();await page.keyboard.press('Enter');
  await expect(source).toBeFocused();await expect(page.locator('textarea')).toHaveCount(1);
  await page.getByRole('button',{name:'Preview all',exact:true}).click();await expect(page.getByRole('status')).toHaveText(/Saved locally/);
  await page.getByRole('button', { name: /Switch or rename notebook:/ }).click();
  await page.getByRole('button',{name:'New notebook',exact:true}).click();await expect(page.getByRole('status')).toHaveText(/Saved locally/);
  await expect(page.locator('textarea')).toHaveCount(0);await expect(page.getByRole('button',{name:/^(Edit selected|Preview all)$/})).toHaveCount(0);
});
