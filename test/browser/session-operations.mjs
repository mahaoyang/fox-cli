import { waitForAsync } from './wait-for-async.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-operation-ui-'));
const base = 'http://127.0.0.1:14227';
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '14227', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser, releaseCompact, releaseReply, releaseModel;
async function api(route, body) {
  const res = await fetch(base + '/api/' + route, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const value = await res.json(); assert.ok(res.ok, JSON.stringify(value)); return value;
}
try {
  await once(server.stdout, 'data');
  const { instance } = await api('instances', { name: '操作隔离', simulation: true });
  const route = `instances/${instance.id}`;
  const first = await api(route + '/sessions', {});
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.locator(`[data-tab-session="${first.sessionId}"]`).waitFor();
  const background = page.locator('#background-request');
  const draft = () => page.locator('#prompt-input').evaluate(element => element.value);
  await background.click();
  await page.keyboard.insertText('长时间任务');
  assert.equal(await draft(), '【后台执行：长时间任务】');
  assert.equal(await background.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('fox-task-body')][0].toString()), '长时间任务');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.insertText('检查文案');
  assert.equal(await draft(), '【后台执行：长时间任务】检查文案');
  await page.locator('#prompt-input').fill('【后台执行：长时间任务】');
  await background.click();
  assert.equal(await background.getAttribute('aria-pressed'), 'false');
  assert.equal(await draft(), '长时间任务');
  await background.click();
  assert.equal(await draft(), '【后台执行：】长时间任务');
  await background.click();
  assert.equal(await draft(), '长时间任务');
  await page.locator('#prompt-input').press('Enter');
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  await page.locator('#prompt-input').fill('后台队列继续执行');
  await page.locator('#prompt-input').press('Tab');
  assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), '后台队列继续执行');
  const wake = page.waitForRequest(request => request.url().endsWith('/queue') && request.postDataJSON()?.action === 'wake');
  await page.locator('#prompt-input').press('Enter');
  await wake;
  await page.locator('#session-tab-new').click();
  await page.locator('#session-create').click();
  await page.locator('#session-modal').waitFor({ state: 'hidden' });
  const second = (await api('state')).instances[0].sessionId;
  await waitForAsync(page, async sid => {
    const { instances } = await (await fetch('/api/state')).json();
    return instances[0].conversations.find(s => s.sessionId === sid)?.workState.queueConsumed?.length > 0;
  }, first.sessionId, { timeout: 20000 });
  // Wait for background queued turn to finish before starting a separate compact.
  await waitForAsync(page, async () => { const item = (await (await fetch('/api/state')).json()).instances[0]; return !item.activeSessionIds.length && !item.tasks.length && !item.queues.some(queue => queue.draining); }, null, { timeout: 20000 });
  await page.locator(`[data-tab-session="${first.sessionId}"]`).click();
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('后台队列继续执行'));
  let compactStarted;
  const started = new Promise(resolve => { compactStarted = resolve; });
  const hold = new Promise(resolve => { releaseCompact = resolve; });
  await page.route('**/compact', async intercepted => { compactStarted(); await hold; await intercepted.continue(); });
  await page.locator('#compact-button').click();
  await started;
  // Creating while compact request is held must finish without releasing it.
  await page.locator('#session-tab-new').click();
  await page.locator('#session-create').click();
  await page.locator('#session-modal').waitFor({ state: 'hidden', timeout: 3000 });
  await page.locator(`[data-tab-session="${second}"]`).click();
  const replyHold = new Promise(resolve => { releaseReply = resolve; });
  await page.route('**/prompt', async intercepted => {
    const response = await intercepted.fetch({ postData: JSON.stringify({ ...intercepted.request().postDataJSON(), queued: true }) });
    await replyHold; await intercepted.fulfill({ response });
  });
  const compactionFinished = page.waitForResponse(response => response.url().endsWith('/compact'));
  releaseCompact();
  await page.locator('#prompt-input').fill('第二会话保持运行');
  await page.locator('#prompt-input').press('Enter');
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  await page.locator(`[data-tab-session="${first.sessionId}"]`).click();
  await page.locator('[data-live-status=compacting]').waitFor();
  await page.locator(`[data-tab-session="${second}"]`).click();
  await page.waitForFunction(() => !document.querySelector('#messages').textContent.includes('后台队列继续执行'));
  await waitForAsync(page, async sid => {
    const { instances } = await (await fetch('/api/state')).json();
    return instances[0].sessionId === sid;
  }, second);
  assert((await compactionFinished).ok(), 'the background compaction finished successfully');
  assert.equal(await page.locator('#cancel-reply').isVisible(), true, 'compression completion cannot clear another running reply');
  releaseReply();
  await page.locator('#cancel-reply').waitFor({ state: 'hidden' });
  let modelStarted;
  const changing = new Promise(resolve => { modelStarted = resolve; });
  const modelHold = new Promise(resolve => { releaseModel = resolve; });
  await page.route('**/model', async intercepted => { modelStarted(); await modelHold; await intercepted.continue(); });
  await page.locator('#current-model').click();
  await page.locator('[data-effort=high]').click();
  await changing;
  await page.locator('#session-tab-new').click();
  await page.locator('#session-create').click();
  await page.locator('#session-modal').waitFor({ state: 'hidden', timeout: 3000 });
  await page.locator(`[data-tab-session="${first.sessionId}"]`).click();
  releaseModel();
  await waitForAsync(page, async ({ route, sid }) => {
    const state = await (await fetch('/api/state')).json();
    const snapshot = state.instances[0].conversations.find(s => s.sessionId === sid);
    return snapshot.session?.configOptions?.some(o => o.id === 'reasoning_effort' && o.currentValue === 'high');
  }, { route, sid: second });
  assert.deepEqual(errors, []);
  console.log('PASS browser: background queue continues, creation/navigation during compression, isolated transcript and selection');
} finally {
  releaseCompact?.(); releaseReply?.(); releaseModel?.(); await browser?.close(); server.kill(); await once(server, 'exit'); await fs.rm(data, { recursive: true, force: true });
}
