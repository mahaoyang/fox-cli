import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readPublicAsset } from './fixture-files.mjs';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://fox.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    await route.fulfill(path === '/' ? { contentType: 'text/html', body: `
      <style>.hidden { display: none; }</style>
      <div class="composer"><textarea id="prompt-input"></textarea>
        <button id="toggle">Toggle</button><button id="open">Model</button>
        <button id="threshold-display">80%</button><input id="threshold" class="hidden" type="number">
      </div>
      <div id="model" class="modal hidden"><button id="choose">Choose</button><button id="close">Close</button></div>
      <input id="outside"><button id="elsewhere">Elsewhere</button>` } : { contentType: 'text/javascript', body: path.startsWith('/shared/') ? await fs.readFile(new URL('../..' + path, import.meta.url)) : await readPublicAsset(path) });
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async () => {
    const { initPromptEditor } = await import('/features/composer/prompt-editor.js');
    const { createComposerFocus } = await import('/features/composer/focus.js');
    initPromptEditor();
    const input = document.querySelector('#prompt-input');
    const model = document.querySelector('#model');
    const threshold = document.querySelector('#threshold');
    window.focusManager = createComposerFocus({ input, root: document.querySelector('.composer'), surfaces: [model, threshold] });
    document.querySelector('#open').onclick = () => model.classList.remove('hidden');
    document.querySelector('#close').onclick = () => model.classList.add('hidden');
    document.querySelector('#choose').onclick = () => setTimeout(() => model.classList.add('hidden'), 80);
    document.querySelector('#threshold-display').onclick = () => { threshold.classList.remove('hidden'); threshold.focus(); };
    threshold.onkeydown = event => { if (event.key === 'Enter' || event.key === 'Escape') threshold.blur(); };
    threshold.onblur = () => threshold.classList.add('hidden');
    input.value = 'abcd'; input.focus(); input.setSelectionRange(2);
  });
  const focused = () => page.waitForFunction(() => document.activeElement.id === 'prompt-input');
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.locator('#toggle').click(); await focused();
  await page.keyboard.type('X');
  assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), 'abXcd', 'restore insertion point, not just editor element');
  await page.locator('#open').click(); await frames();
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'prompt-input', 'open modal keeps focus');
  await page.locator('#choose').click(); await focused();
  await page.keyboard.type('Y');
  assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), 'abXYcd');
  await page.locator('#threshold-display').click(); await frames();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'threshold', 'inline edit retains focus');
  await page.keyboard.press('Escape'); await focused();
  await page.locator('#threshold-display').click();
  await page.locator('#outside').click(); await frames();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'outside', 'blur to another field must not steal focus');
  await page.locator('#open').click(); await page.locator('#choose').click();
  await page.locator('#outside').click();
  await page.waitForFunction(() => document.querySelector('#model').classList.contains('hidden'));
  await frames();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'outside', 'late async completion must not steal focus');
  await page.locator('#toggle').focus(); await page.keyboard.press('Space'); await focused();
  await page.locator('#toggle').focus(); await page.keyboard.press('Tab'); await frames();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open', 'Tab navigation remains available');
  await page.evaluate(() => { const input = document.querySelector('#prompt-input'); input.focus(); input.setSelectionRange(1, 3); });
  await page.locator('#toggle').click(); await focused();
  await page.keyboard.type('Z');
  assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), 'aZYcd', 'selected text remains selected across toolbar actions');
  await page.evaluate(() => { document.querySelector('#prompt-input').disabled = true; });
  await page.locator('#toggle').click(); await frames();
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'prompt-input');
  await page.evaluate(() => { document.querySelector('#prompt-input').disabled = false; window.focusManager.destroy(); });
  await page.locator('#toggle').click(); await frames();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'toggle', 'destroy releases listeners');
  assert.deepEqual(errors, []);
  console.log('PASS browser: composer caret recovery, modal completion, inline editing, keyboard navigation and late completion focus ownership');
} finally { await browser.close(); }
