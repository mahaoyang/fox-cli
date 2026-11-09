import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-offline-flow-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DESKTOP: '0', FOX_DATA_DIR: directory, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
try {
  const [ready] = await once(server.stdout, 'data');
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.route('**/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }));
  await page.goto('http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1]);
  await page.evaluate(async () => {
    const { initPromptEditor } = await import('/modules/prompt-editor.js');
    const { createFlowPanel } = await import('/modules/flow-panel.js');
    document.body.innerHTML = '<button id="flow-toggle"></button><div class="chat-body"><textarea id="prompt-input"></textarea></div>';
    initPromptEditor();
    const panel = createFlowPanel();
    const text = '```fox-flow\n' + JSON.stringify({ title: '批注输入', nodes: [{ id: 'image', title: '截图', status: 'done' }], edges: [] }) + '\n```';
    panel.sync('cite-input', [{ role: 'assistant', text }]);
    document.querySelector('#flow-toggle').click();
  });
  await page.evaluate(() => {
    document.querySelector('.flow-card').open = true;
    document.querySelector('.flow-actions button').click();
  });
  const input = page.getByRole('textbox', { name: '批注修改要求' });
  await input.pressSequentially('first');
  assert.equal(await input.inputValue(), 'first');
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await input.fill('');
  // Drive Chromium's IME composition, rather than inserting a final Chinese string only.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'w', selectionStart: 1, selectionEnd: 1 });
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await cdp.send('Input.imeSetComposition', { text: 'wo', selectionStart: 2, selectionEnd: 2 });
  assert.equal(await input.inputValue(), 'wo');
  await cdp.send('Input.imeSetComposition', { text: '我', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: '我' });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await input.pressSequentially('a');
  assert.equal(await input.inputValue(), '我a');
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  const draft = await page.evaluate(async () => {
    const { draftCites } = await import('/modules/flow-cites.js');
    return draftCites(document.querySelector('#prompt-input').value).map(c => c.instruction).join('');
  });
  assert.ok(draft.includes('我a'), 'annotation stays synchronized to composer');
  assert.ok(!draft.includes('wo'), 'unfinished composition is replaced by committed text');
  console.log('PASS browser: annotation keeps first character, focus and Chinese IME composition while syncing composer');

} finally {
  await browser?.close();
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  await fs.rm(directory, { recursive: true, force: true });
}
