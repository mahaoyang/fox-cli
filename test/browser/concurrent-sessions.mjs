import { waitForAsync } from './wait-for-async.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-concurrent-ui-'));
const base = 'http://127.0.0.1:14219';
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, PORT: '14219', HOST: '127.0.0.1', FOX_IDLE_MS: '700', FOX_GRACE_MS: '700' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
async function api(route, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(base + '/api/' + route, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const value = await res.json(); assert.ok(res.ok, JSON.stringify(value)); return value;
}
try {
  await once(server.stdout, 'data');
  const { instance } = await api('instances', { name: '并发测试', simulation: true });
  const route = `instances/${instance.id}`;
  const first = await api(route + '/sessions', {});
  browser = await chromium.launch({ ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    window.EventSource = class {
      constructor(url) {
        this.url = url;
        this.handlers = [];
        this.resume();
        if (url === '/api/session-replies/events') window.replyTestEventSource = this;
        else window.activeTestEventSource = this;
      }
      addEventListener(type, handler) {
        this.handlers.push([type, handler]);
        this.connection.addEventListener(type, handler);
      }
      resume() {
        this.connection = new NativeEventSource(this.url);
        for (const [type, handler] of this.handlers) this.connection.addEventListener(type, handler);
      }
      close() { this.connection.close(); }
    };
  });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // Keep both simulated turns alive long enough to exercise navigation reliably.
  await page.route('**/prompt', async intercepted => {
    const request = intercepted.request();
    await intercepted.continue({ postData: JSON.stringify({ ...request.postDataJSON(), queued: true }) });
  });
  await page.goto(base);
  await page.locator(`[data-tab-session="${first.sessionId}"]`).waitFor();
  await page.waitForFunction(() => Boolean(window.replyTestEventSource));
  const writeStatus = value => page.evaluate(message => {
    window.replyTestEventSource.connection.dispatchEvent(new MessageEvent('conversation-write-status', {
      data: JSON.stringify(message),
    }));
  }, value);
  await writeStatus('写入故障测试');
  const status = page.locator('#work-save-status');
  await status.filter({ hasText: '会话保存失败 · 写入故障测试' }).waitFor();
  await writeStatus(null);
  await status.waitFor({ state: 'hidden' });
  await page.locator('#prompt-input').fill('第一个会话独立执行');
  await page.locator('#prompt-input').press('Enter');
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  await page.locator('#session-tab-new').click();
  await page.locator('#session-create').click();
  await page.locator('.session-creating-overlay').waitFor({ state: 'hidden' });
  let profile = (await api('state')).instances[0];
  const second = profile.sessionId;
  assert.notEqual(second, first.sessionId);
  assert.deepEqual(profile.activeSessionIds, [first.sessionId], 'creation preserves background reply');
  // Drag into B while A is replying, then navigate before upload completes.
  let releaseUpload, uploadStarted;
  const uploadGate = new Promise(resolve => { releaseUpload = resolve; });
  const started = new Promise(resolve => { uploadStarted = resolve; });
  let selectionRequests = 0;
  page.on('request', request => { if (request.url().includes('/select-session')) selectionRequests++; });
  await page.route('**/files?*', async intercepted => {
    if (intercepted.request().method() === 'POST' && intercepted.request().postDataJSON()?.data) {
      uploadStarted(); await uploadGate;
    }
    await intercepted.continue();
  });
  const beforeSelectionRequests = selectionRequests;
  await page.locator('#prompt-input').fill('附件草稿');
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['dropped while another session runs'], 'concurrent.txt', { type: 'text/plain' }));
    document.querySelector('.composer-input').dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  await started;
  assert.equal(selectionRequests, beforeSelectionRequests, 'attachments do not reconnect or select an existing session');
  await page.locator(`[data-tab-session="${first.sessionId}"]`).click();
  await page.locator(`[data-tab-session="${first.sessionId}"].active`).waitFor();
  releaseUpload();
  await waitForAsync(page, async ({ id, sid }) => {
    const { instances } = await (await fetch('/api/state')).json();
    return instances.find(i => i.id === id).conversations.find(s => s.sessionId === sid).workState?.draft?.includes('concurrent.txt');
  }, { id: instance.id, sid: second });
  assert.ok(!(await page.locator('#prompt-input').evaluate(input => input.value)).includes('concurrent.txt'));
  await page.locator(`[data-tab-session="${second}"]`).click();
  await page.waitForFunction(() => document.querySelector('#prompt-input').value.includes('concurrent.txt'));
  assert.ok((await api('state')).instances[0].activeSessionIds.includes(first.sessionId), 'background reply survives attachment completion');
  await page.unroute('**/files?*');
  await page.locator('#prompt-input').fill('第二个会话独立执行');
  await page.locator('#prompt-input').press('Enter');
  await waitForAsync(page, async id => {
    const { instances } = await (await fetch('/api/state')).json();
    return instances.find(i => i.id === id).activeSessionIds.length === 2;
  }, instance.id);
  await page.locator('#cancel-reply').click();
  await waitForAsync(page, async id => {
    const { instances } = await (await fetch('/api/state')).json();
    return instances[0].activeSessionIds.length === 1 && instances[0].activeSessionIds[0] === id;
  }, first.sessionId);
  await page.locator(`[data-tab-session="${first.sessionId}"]`).click();
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('第一个会话独立执行'));
  assert.ok(!(await page.locator('#messages').innerText()).includes('第二个会话独立执行'));
  await page.reload();
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  await page.locator('#cancel-reply').click();
  await page.locator('#cancel-reply').waitFor({ state: 'hidden' });
  assert.deepEqual((await api('state')).instances[0].activeSessionIds, []);
  await page.unroute('**/prompt');
  await page.route('**/prompt', route => route.fulfill({
    status: 502, json: { code: 'result_unconfirmed', error: '请求结果待核实：连接已断开' },
  }));
  await page.locator('#prompt-input').fill('结果未知的提交');
  await page.locator('#prompt-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('请求结果待核实'));
  assert.equal(await page.locator('#prompt-input').evaluate(input => input.value), '');
  await page.unroute('**/prompt');
  const transcript = page.waitForResponse(response => response.url().includes('/session-transcript?') && response.ok());
  await page.evaluate(() => window.activeTestEventSource.close());
  try {
    await api(route + '/prompt', { sessionId: first.sessionId, text: '断线期间的回复' });
  } finally {
    await page.evaluate(() => window.activeTestEventSource.resume());
  }
  await transcript;
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('断线期间的回复'));
  assert.equal(await page.locator('#messages .message.user').filter({ hasText: '断线期间的回复' }).count(), 1, 'reconnect recovers history without duplicating the user message');
  let allowImage, imageStarted;
  const imageGate = new Promise(resolve => { allowImage = resolve; });
  const imageRequest = new Promise(resolve => { imageStarted = resolve; });
  const isImageUpload = request => request.method() === 'POST' && request.postDataJSON()?.name === 'queued-image.png' && request.postDataJSON()?.data;
  await page.route('**/files?*', async intercepted => {
    if (isImageUpload(intercepted.request())) {
      imageStarted();
      await imageGate;
    }
    await intercepted.continue();
  });
  const directRequests = [];
  page.on('request', request => {
    if (/\/(prompt|steer)$/.test(new URL(request.url()).pathname)) directRequests.push(request.url());
  });
  const uploadedImage = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/files') && isImageUpload(response.request()));
  void uploadedImage.catch(() => {});
  const input = page.locator('#prompt-input');
  await input.fill('慢速图片排队验证 ');
  await input.evaluate(el => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), value => value.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'queued-image.png', { type: 'image/png' }));
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  try {
    await imageRequest;
    assert.equal(await input.getAttribute('data-input-status'), 'waiting');
    await input.press('Enter');
    await page.locator('.queue-edit[title="附件上传中，完成后按序自动入队"]').waitFor({ timeout: 5000 });
    assert.deepEqual(directRequests, []);
  } finally {
    allowImage();
  }
  const { token } = await (await uploadedImage).json();
  assert.ok(token);
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('慢速图片排队验证'));
  const savedTranscript = await api(route + '/session-transcript?sessionId=' + encodeURIComponent(first.sessionId));
  assert.ok(JSON.stringify(savedTranscript).includes(token), 'the queued prompt uses the completed upload token');
  assert.deepEqual(directRequests, [], 'the browser never used the direct prompt or steering route');
  await page.locator('#cancel-reply').click();
  await page.locator('#cancel-reply').waitFor({ state: 'hidden' });
  console.log('PASS browser: a delayed image is staged and sent through the queue with its completed token');
  await page.unroute('**/files?*');
  await api(route + '/queue', { sessionId: first.sessionId, action: 'pause' });
  await api(route + '/work-state', { sessionId: first.sessionId, value: { queue: [{ id: 'edit-upload', text: '队列原任务' }] } }, 'PATCH');
  const row = page.locator('[data-queue-id="edit-upload"]');
  await row.locator('.queue-edit').click();
  const queueEditor = row.locator('.queue-editor');
  await queueEditor.fill('队列编辑草稿 ');
  let releaseEditUpload, startEditUpload;
  const editUploadGate = new Promise(resolve => { releaseEditUpload = resolve; });
  const editUploadStarted = new Promise(resolve => { startEditUpload = resolve; });
  await page.route('**/files?*', async intercepted => {
    if (intercepted.request().postDataJSON()?.name === 'queue-edit.txt' && intercepted.request().postDataJSON()?.data) {
      startEditUpload();
      await editUploadGate;
    }
    await intercepted.continue();
  });
  async function readQueuedText() {
    const { instances } = await api('state');
    return instances[0].conversations.find(session => session.sessionId === first.sessionId).workState.queue[0]?.text;
  }
  await queueEditor.evaluate(el => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['queue edit upload'], 'queue-edit.txt', { type: 'text/plain' }));
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  try {
    await editUploadStarted;
    assert.equal(await queueEditor.getAttribute('data-input-status'), 'waiting');
    assert.equal(await readQueuedText(), '队列原任务', 'typing and pasting leave the persisted command intact');
    await queueEditor.press('Enter');
    await row.locator('.queue-editor[aria-busy="true"]').waitFor();
    assert.equal(await readQueuedText(), '队列原任务', 'saving waits without persisting the upload placeholder');
  } finally {
    releaseEditUpload();
  }
  await row.locator('.queue-edit').filter({ hasText: '队列编辑草稿' }).waitFor();
  assert.match(await readQueuedText(), /队列编辑草稿.*queue-edit\.txt/);
  assert.doesNotMatch(await readQueuedText(), /上传中/);
  console.log('PASS browser: queue editor holds the prior command until its shared attachment upload completes');
  const committedText = await readQueuedText();
  await page.unroute('**/files?*');
  await page.route('**/files?*', async intercepted => {
    if (intercepted.request().postDataJSON()?.name === 'failed-edit.txt') {
      await intercepted.fulfill({ status: 400, json: { error: '测试上传失败' } });
    } else await intercepted.continue();
  });
  await row.locator('.queue-edit').click();
  await queueEditor.fill('不能覆盖原任务');
  await queueEditor.evaluate(el => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['upload failure'], 'failed-edit.txt', { type: 'text/plain' }));
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  await row.locator('.queue-editor[data-input-status="failed"] .is-upload-failed').waitFor();
  await queueEditor.press('Enter');
  await row.locator('.queue-edit').filter({ hasText: '队列编辑草稿' }).waitFor();
  assert.equal(await readQueuedText(), committedText, 'a failed edit leaves the prior command intact');
  await page.locator('#queue-attention').filter({ hasText: '队列编辑未保存' }).waitFor();

  // Recover a completion that happened while the workspace event stream was disconnected.
  const completedInBackground = api(route + '/prompt', { sessionId: second, text: '连接恢复后的新回复' });
  const secondTab = page.locator(`[data-tab-session="${second}"]`);
  await secondTab.locator('.tab-dot[data-state="running"]').waitFor({ state: 'visible' });
  await page.evaluate(() => window.replyTestEventSource.close());
  await completedInBackground;
  const cancelledLater = api(route + '/prompt', { sessionId: second, text: '断线期间随后取消', queued: true });
  await waitForAsync(page, ({ id, sid }) => fetch('/api/state').then(response => response.json())
    .then(({ instances }) => instances.find(item => item.id === id)?.activeSessionIds.includes(sid)),
  { id: instance.id, sid: second });
  await api(route + '/cancel', { sessionId: second });
  assert.equal((await cancelledLater).result.stopReason, 'cancelled');
  await page.evaluate(() => window.replyTestEventSource.resume());
  await secondTab.locator('.tab-dot[data-state="unread"]').waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  // Detached pages do not keep idle processes alive forever.
  await page.close();
  for (let i = 0; i < 40; i++) {
    if ((await api('state')).instances[0].status === 'stopped') break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal((await api('state')).instances[0].status, 'stopped');
  console.log('PASS browser: create during reply, parallel turns, isolated cancellation/history, reload recovery and idle process recycling');
} finally {
  await browser?.close(); server.kill(); await once(server, 'exit'); await fs.rm(data, { recursive: true, force: true });
}
