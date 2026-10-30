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
async function api(route, body) {
  const res = await fetch(base + '/api/' + route, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const value = await res.json(); assert.ok(res.ok, JSON.stringify(value)); return value;
}
try {
  await once(server.stdout, 'data');
  const { instance } = await api('instances', { name: '并发测试', simulation: true });
  const route = `instances/${instance.id}`;
  const first = await api(route + '/sessions', {});
  browser = await chromium.launch({ ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // Keep both simulated turns alive long enough to exercise navigation reliably.
  await page.route('**/prompt', async intercepted => {
    const request = intercepted.request();
    await intercepted.continue({ postData: JSON.stringify({ ...request.postDataJSON(), queued: true }) });
  });
  await page.goto(base);
  await page.locator(`[data-session="${first.sessionId}"]`).waitFor();
  await page.locator('#prompt-input').fill('第一个会话独立执行');
  await page.locator('#prompt-input').press('Enter');
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  await page.locator('#new-chat').click();
  await page.locator('#session-create').click();
  await page.locator('#session-modal').waitFor({ state: 'hidden' });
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
  await page.locator(`[data-session="${first.sessionId}"]`).click();
  releaseUpload();
  await waitForAsync(page, async ({ id, sid }) => {
    const { instances } = await (await fetch('/api/state')).json();
    return instances.find(i => i.id === id).conversations.find(s => s.sessionId === sid).workState?.draft?.includes('⟦concurrent.txt⟧');
  }, { id: instance.id, sid: second });
  assert.ok(!(await page.locator('#prompt-input').evaluate(input => input.value)).includes('⟦concurrent.txt⟧'));
  await page.locator(`[data-session="${second}"]`).click();
  await page.waitForFunction(() => document.querySelector('#prompt-input').value.includes('⟦concurrent.txt⟧'));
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
  await page.locator(`[data-session="${first.sessionId}"]`).click();
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('第一个会话独立执行'));
  assert.ok(!(await page.locator('#messages').innerText()).includes('第二个会话独立执行'));
  await page.reload();
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  await page.locator('#cancel-reply').click();
  await page.locator('#cancel-reply').waitFor({ state: 'hidden' });
  assert.deepEqual((await api('state')).instances[0].activeSessionIds, []);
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
