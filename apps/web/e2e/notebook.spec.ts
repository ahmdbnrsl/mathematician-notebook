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
  await page.getByRole('group', { name: 'Cell 1 view', exact: true }).getByRole('button', { name: 'Preview', exact: true }).click();
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: 'image/png' });
}

for (const theme of ['light', 'dark'] as const) {
  test(`system ${theme}, toggle, persistence and exact palette`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await page.evaluate(() => localStorage.getItem('research-notebook-theme'))).toBeNull();
    await expect(page.locator('body')).toHaveCSS('background-color', theme === 'light' ? 'rgb(250, 250, 250)' : 'rgb(9, 9, 11)');
    await expect(page.locator('body')).toHaveCSS('color', theme === 'light' ? 'rgb(24, 24, 27)' : 'rgb(250, 250, 250)');
    await expect(page.locator('.appbar')).toHaveCSS('background-color', theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(24, 24, 27)');
    await expect(page.locator('.appbar')).toHaveCSS('border-bottom-color', theme === 'light' ? 'rgb(228, 228, 231)' : 'rgb(39, 39, 42)');
    await expect(page.locator('.document-tab')).toHaveCSS('color', theme === 'light' ? 'rgb(15, 118, 110)' : 'rgb(94, 234, 212)');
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
      await expect(page.getByRole('button', { name: 'Save notebook', exact: true })).toHaveCSS('outline-style', 'solid');
      await capture(page, info, 'empty');
      await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
      await expect(page.getByRole('status')).toHaveText(/Saved locally/);
      await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
      await page.getByRole('textbox', { name: 'Markdown source 1', exact: true }).fill(markdown);
      await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
      await page.getByRole('textbox', { name: 'Markdown source 2', exact: true }).fill(second);
      await page.getByRole('group', { name: 'Cell 1 view', exact: true }).getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(page.getByRole('status')).toHaveText(/Unsaved changes/);
      await expect(page.getByRole('heading', { name: 'A finite sum' })).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Markdown source 2' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const code = page.locator('.prose pre');
      await expect(code).toHaveCSS('overflow-x', 'auto');
      expect(await code.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
      await expect(page.locator('.prose')).toHaveCSS('color', theme === 'light' ? 'rgb(24, 24, 27)' : 'rgb(250, 250, 250)');
      await expect(code).toHaveCSS('background-color', theme === 'light' ? 'rgb(244, 244, 245)' : 'rgb(39, 39, 42)');
      await capture(page, info, 'mixed');
      await page.getByRole('button', { name: 'Hide notebook sidebar' }).click();
      await expect(page.locator('#library')).toBeHidden();
      await capture(page, info, 'collapsed');
      await page.getByRole('button', { name: 'Show notebook sidebar' }).click();
      await expect(page.locator('#library')).toBeVisible();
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
  await expect(page.locator('.prose')).toHaveCSS('font-family', /Newsreader/);
  await expect(page.getByRole('heading', { name: 'A finite sum' })).toHaveCSS('font-family', /Newsreader/);
  await expect(page.getByRole('button', { name: 'Save notebook', exact: true })).toHaveCSS('font-family', /Inter/);
  await expect(page.getByRole('textbox', { name: 'Markdown source 2' })).toHaveCSS('font-family', /IBM Plex Mono/);
  await expect(page.locator('.prose pre')).toHaveCSS('font-family', /IBM Plex Mono/);
  expect(external).toEqual([]);
  await info.attach('font-readiness', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
});

test('save/reopen preserves source, cell identity/order, insertion and deletion', async ({ page }) => {
  await populate(page);
  await page.getByRole('group', { name: 'Cell 1 view', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
  const ids = await page.locator('textarea').evaluateAll(els => els.map(el => el.id));
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(/Saved locally/);
  await page.reload();
  await page.getByRole('navigation', { name: 'Saved notebooks' }).getByRole('button', { name: new RegExp(title) }).click();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(title);
  await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toHaveValue(markdown);
  await expect(page.getByRole('textbox', { name: 'Markdown source 2', exact: true })).toHaveValue(second);
  expect(await page.locator('textarea').evaluateAll(els => els.map(el => el.id))).toEqual(ids);
  await page.getByRole('button', { name: '＋ Insert Markdown above' }).click();
  await expect(page.getByRole('textbox', { name: 'Markdown source 1', exact: true })).toBeFocused();
  expect(await page.locator('textarea').evaluateAll(els => els.slice(1).map(el => el.id))).toEqual(ids);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete cell 1', exact: true }).click();
  expect(await page.locator('textarea').evaluateAll(els => els.map(el => el.id))).toEqual(ids);
});

test('unsafe Markdown remains inert', async ({ page }) => {
  await createNotebook(page);
  await page.getByRole('button', { name: '＋ Add Markdown cell', exact: true }).click();
  await page.getByRole('textbox', { name: 'Markdown source 1' }).fill('# Safe heading\n\n<script>window.e2eInjected = true</script>\n\n<img src=x onerror="window.e2eInjected=true">\n\n[Unsafe](javascript:alert(1))\n\n[Safe link](https://example.com)');
  await page.getByRole('button', { name: 'Preview all cells' }).click();
  await expect(page.getByRole('heading', { name: 'Safe heading' })).toBeVisible();
  await expect(page.locator('.prose script, .prose img')).toHaveCount(0);
  await expect(page.locator('.prose a').filter({ hasText: 'Unsafe' })).not.toHaveAttribute('href', /javascript:/i);
  await expect(page.getByRole('link', { name: 'Safe link', exact: true })).toHaveAttribute('href', 'https://example.com');
  expect(await page.evaluate(() => 'e2eInjected' in window)).toBe(false);
});

test('unsaved navigation can be cancelled; stale tab save retains its draft', async ({ page, context }) => {
  await populate(page);
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'New notebook', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Notebook title' })).toHaveValue(title);
  await expect(page.getByRole('status')).toHaveText(/Unsaved changes/);
  await page.getByRole('button', { name: 'Save notebook', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(/Saved locally/);
  const other = await context.newPage();
  await other.goto('/');
  await other.getByRole('navigation', { name: 'Saved notebooks' }).getByRole('button', { name: new RegExp(title) }).click();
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
  await page.getByRole('button', {name:'Preview all cells'}).click();
  await expect(page.locator('.katex')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check('16px KaTeX_Main'))).toBe(true);
  expect(external).toEqual([]);
  await page.getByRole('button', {name:'Edit all cells'}).click();
  await expect(page.getByRole('textbox', {name:'Markdown source 1'})).toHaveValue(source);
});
