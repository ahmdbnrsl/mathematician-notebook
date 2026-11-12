// Optional functional smoke against the separately started generated UI Lab.
// Uses product development-only Playwright; nothing is copied into the lab.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../../apps/web/package.json',import.meta.url));
const {chromium,expect}=require('@playwright/test');
const browser=await chromium.launch({channel:'chromium'});
try {
  const context=await browser.newContext({viewport:{width:1440,height:960}});
  const external=[], errors=[];
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin!=='http://127.0.0.1:5174') {external.push(route.request().url());return route.abort();}
    return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:5174');
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByText('UI Lab — in-memory visual simulation only',{exact:true})).toHaveCount(0);
  await expect(page.getByText(/Preview only — edits and saves/)).toBeVisible();
  await page.goto('http://127.0.0.1:5174/?dev=1');
  await expect(page.getByText('UI Lab — in-memory visual simulation only',{exact:true})).toBeVisible();
  await expect(page.getByLabel('Markdown preview 1',{exact:true})).toBeVisible();
  await expect(page.getByLabel('Markdown source 2',{exact:true})).toBeVisible();
  const scenario=page.getByRole('combobox',{name:/^Scenario/});
  await page.getByLabel('Notebook title',{exact:true}).fill('Changed fixture');
  await page.getByRole('button',{name:'Reset fixture',exact:true}).click();
  await expect(page.getByLabel('Notebook title',{exact:true})).toHaveValue('Finite sums — UI fixture');
  await scenario.selectOption('empty');await expect(page.getByRole('heading',{name:'Begin with a question.'})).toBeVisible();
  await scenario.selectOption('unsaved');await expect(page.getByRole('button',{name:'Save notebook',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Save notebook',exact:true}).click();await expect(scenario).toHaveValue('saved');
  await scenario.selectOption('error');await expect(page.getByRole('alert')).toContainText('Simulated save conflict');
  await scenario.selectOption('loading');await expect(page.getByRole('button',{name:'New notebook',exact:false})).toBeDisabled();
  await expect(page.getByLabel('Notebook title',{exact:true})).toBeDisabled();
  await scenario.selectOption('long');await expect(page.getByLabel('Markdown preview 1',{exact:true})).toContainText('A longer explanation');
  await scenario.selectOption('mixed');
  for(const theme of ['light','dark']) {
    if(theme==='dark')await page.getByRole('button',{name:'Switch to dark theme'}).click();
    for(const width of [390,1440]) {
      await page.setViewportSize({width,height:960});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${theme} ${width}: overflow`);
    }
  }
  await page.evaluate(()=>document.fonts.ready);
  assert.ok(await page.evaluate(()=>document.fonts.check('16px Inter')&&document.fonts.check('16px Newsreader')));
  assert.deepEqual(await page.evaluate(async()=>({databases:(await indexedDB.databases()).length,local:localStorage.length,session:sessionStorage.length})),{databases:0,local:0,session:0});
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log('PASS: seven fixture scenarios, both themes at 390/1440px, local fonts, zero browser persistence, external requests or page errors. Functional checks only; visual QA belongs to AI Studio/owner.');
} finally {await browser.close();}
