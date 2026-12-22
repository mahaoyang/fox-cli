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
    const { initPromptEditor } = await import('/features/composer/prompt-editor.js');
    const { createFlowPanel } = await import('/components/session-panels/flow-panel.js');
    document.body.innerHTML = '<button id="flow-toggle"></button><div class="chat-body"><div class="workspace-bento"><template data-component-slot="workspace-panels"></template></div><textarea id="prompt-input"></textarea></div>';
    initPromptEditor();
    const { createAnnotationDrafts } = await import('/features/composer/annotation-drafts.js');
    const records = new Map(JSON.parse(localStorage.getItem('annotation-fixture') || '[]'));
    window.annotations = createAnnotationDrafts({ get: key => records.get(key) || {}, set(key, patch) { records.set(key, { ...records.get(key), ...patch }); localStorage.setItem('annotation-fixture', JSON.stringify([...records])); } });
    const panel = window.panel = createFlowPanel({ selected: () => window.liveTarget, annotations: window.annotations });
    window.messages = [];
    const text = '```fox-flow\n' + JSON.stringify({ title: '批注输入', nodes: [{ id: 'image', title: '截图', status: 'done' }], edges: [] }) + '\n```';
    window.messages = [{ role: 'assistant', text }];
    panel.sync('cite-input', window.messages);
    document.querySelector('#prompt-input').value = '正文保持不动';
    document.querySelector('#flow-toggle').click();
  });
  await page.evaluate(() => {
    document.querySelector('.flow-card').open = true;
    document.querySelector('.flow-actions button').click();
  });
  const input = page.getByRole('textbox', { name: '批注修改要求' });
  assert.equal(await input.evaluate(el => !!el.closest('.flow-detail')), true, 'edit in place beside the annotation');
  await input.pressSequentially('first');
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), 'first');
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await input.fill('');
  // Drive Chromium's IME composition, rather than inserting a final Chinese string only.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'w', selectionStart: 1, selectionEnd: 1 });
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await cdp.send('Input.imeSetComposition', { text: 'wo', selectionStart: 2, selectionEnd: 2 });
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), 'wo');
  await cdp.send('Input.imeSetComposition', { text: '我', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: '我' });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await input.pressSequentially('a');
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), '我a');
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  const draft = await page.evaluate(() => ({ items: window.annotations.get('cite-input'), body: document.querySelector('#prompt-input').value }));
  assert.equal(draft.items[0].instruction, '我a');
  assert.equal(draft.body, '正文保持不动', 'annotation editing never writes composer text');
  assert.equal(await page.locator('[data-annotation-projection] .prompt-file-stem').textContent(), '截图');
  assert.ok(!(await page.locator('[data-annotation-projection] .prompt-file-stem').textContent()).includes('我a'));
  // A transcript refresh and graph replacement cannot detach the native editor or its undo state.
  await page.evaluate(() => window.panel.sync('cite-input', window.messages));
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await page.evaluate(() => {
    window.panel.sync('cite-input', [{ role: 'assistant', text: '```fox-flow\n' + JSON.stringify({ title: '另一张图', nodes: [{ id: 'other', title: '其他', status: 'done' }], edges: [] }) + '\n```' }]);
  });
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), '我a');
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  assert.equal(await input.evaluate(el => !!el.closest('.flow-detail')), true);
  await input.pressSequentially('1234567890');
  await input.press('Control+z');
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), '我a123456789', 'native annotation undo remains independent');
  await input.fill('我a123');
  await page.locator('#prompt-input').focus();
  assert.equal(await page.evaluate(() => window.annotations.get('cite-input')[0].instruction), '我a123');
  // Switching sessions never carries notes or body edits into the other owner.
  await page.evaluate(() => window.panel.sync('other-session', []));
  assert.equal(await page.locator('[data-annotation-projection]').count(), 0);
  await page.evaluate(() => window.panel.sync('cite-input', window.messages));
  assert.equal(await page.evaluate(() => window.annotations.get('cite-input')[0].instruction), '我a123');
  await page.locator('[data-annotation-projection] .prompt-file-stem').click();
  await input.press('Control+a');
  await input.pressSequentially('first');
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), 'first');
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  // Deleting in the annotation editor must never transfer focus to the composer,
  // including when an empty instruction removes its projected card.
  await input.press('Control+a');
  await page.keyboard.press('Backspace');
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), '');
  assert.equal(await page.locator('[data-annotation-projection]').count(), 0);
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await page.keyboard.type('first');
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), 'first');
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await page.evaluate(() => {
    const item = window.annotations.get('cite-input')[0];
    window.annotations.set('cite-input', [item, { ...item, id: 'second-note', instruction: '第二条' }]);
  });
  await page.locator('#prompt-input').focus();
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('[data-annotation-projection]')].at(-1);
    const range = document.createRange(); range.setStartAfter(card); range.collapse(true);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  });
  await page.keyboard.press('Backspace');
  assert.equal(await page.locator('[data-annotation-projection]').count(), 1);
  assert.equal(await page.locator('#prompt-input').evaluate(el => document.activeElement === el), true);
  await page.keyboard.press('Backspace');
  assert.equal(await page.locator('[data-annotation-projection]').count(), 0);
  assert.equal(await page.locator('#prompt-input').evaluate(el => document.activeElement === el), true);
  await page.keyboard.press('Backspace');
  assert.equal(await page.locator('#prompt-input').evaluate(el => el.value), '正文保持不');
  await page.evaluate(() => { document.querySelector('#prompt-input').value = '正文保持不动'; });
  // The explicit live action uses the same editor and protects edits made during delivery.
  const liveGraph = { title: '实时图', nodes: [{ id: 'live-node', title: '实时对象', status: 'running' }], edges: [] };
  let releaseLive, liveMode = 'delay', liveRequest;
  await page.route('**/api/instances/fixture/live**', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { revision: 1, graph: liveGraph, events: [] } });
    liveRequest = route.request().postDataJSON();
    if (liveMode === 'delay') await new Promise(resolve => { releaseLive = resolve; });
    return route.fulfill(liveMode === 'fail' ? { status: 503, json: { error: '实时发送失败' } } : { json: { ok: true } });
  });
  await page.evaluate(graph => {
    window.liveTarget = { id: 'fixture', sessionId: 's' };
    document.dispatchEvent(new CustomEvent('fox-live', { detail: { id: 'fixture', sessionId: 's', revision: 1, graph, events: [] } }));
    document.querySelector('.flow-card').open = true;
    document.querySelector('.flow-actions button').click();
  }, liveGraph);
  await input.fill('实时调整');
  assert.equal(await page.getByRole('button', { name: '发送调整', exact: true }).count(), 0);
  assert.equal(await input.evaluate(el => el.value ?? el.textContent), '实时调整');
  assert.equal(await page.locator('[data-annotation-projection]').count(), 1);
  assert.equal(await page.locator('#prompt-input').evaluate(el => el.value), '正文保持不动');
  console.log('PASS browser: annotation editing, IME, undo, isolation, removal and live draft without extra send button');

} finally {
  await browser?.close();
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  await fs.rm(directory, { recursive: true, force: true });
}
