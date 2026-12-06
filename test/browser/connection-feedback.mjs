import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-feedback-'));
let base;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser, releaseHistory, releaseStart, releaseError;
async function api(route, body) {
  const response = await fetch(`${base}/api/${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json(); assert.ok(response.ok, JSON.stringify(data)); return data;
}
try {
  const [ready] = await once(server.stdout, 'data');
  base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  const { instance: a } = await api('instances', { name: '慢连接', simulation: true });
  await api(`instances/${a.id}/sessions`, {});
  await api(`instances/${a.id}/stop`, {});
  const { instance: b } = await api('instances', { name: '另一配置', simulation: true });
  await api(`instances/${b.id}/sessions`, {});
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const historyHold = new Promise(resolve => { releaseHistory = resolve; });
  const startHold = new Promise(resolve => { releaseStart = resolve; });
  let historyStarted, startStarted;
  const historyPending = new Promise(resolve => { historyStarted = resolve; });
  const startPending = new Promise(resolve => { startStarted = resolve; });
  await page.route(`**/instances/${a.id}/select-session`, async route => {
    if (route.request().postDataJSON().connect === false) { historyStarted(); await historyHold; }
    await route.continue();
  });
  await page.route(`**/instances/${a.id}/start`, async route => { startStarted(); await startHold; await route.continue(); });
  await page.goto(base);
  await historyPending;
  assert.match(await page.locator('#status-chip').innerText(), /连接中/);
  assert.equal(await page.locator('#connect-button').isDisabled(), true);
  assert.equal(await page.locator('#toast').isVisible(), false);
  releaseHistory(); await startPending;
  assert.match(await page.locator('#status-chip').innerText(), /连接中/);
  releaseStart();
  await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
  await page.locator(`#session-tabs [data-profile="${b.id}"]`).click();
  await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
  // Errors from a request belonging to the previous account must stay silent.
  const errorHold = new Promise(resolve => { releaseError = resolve; });
  let errorStarted;
  const errorPending = new Promise(resolve => { errorStarted = resolve; });
  await page.route('**/api/notification-test', async route => { errorStarted(); await errorHold; await route.fulfill({ status: 500, json: { error: '过期失败' } }); });
  await page.evaluate(() => { window.notificationRequest = import('/modules/api.js').then(async ({ api }) => { try { await api('/api/notification-test'); } catch (error) { (await import('/modules/ui.js')).toast(error); } }); });
  await errorPending;
  await page.locator(`#session-tabs [data-profile="${a.id}"]`).click();
  releaseError(); await page.evaluate(() => window.notificationRequest);
  assert.equal(await page.locator('#toast').isVisible(), false);
  await page.evaluate(async () => { const { toast } = await import('/modules/ui.js'); toast('必要错误'); toast('必要错误'); });
  assert.equal(await page.locator('#toast').innerText(), '必要错误');
  await page.locator('#runtime-open').click();
  await page.locator('#toast').waitFor({ state: 'hidden' });
  await page.locator('#runtime-close').click();
  assert.deepEqual(errors, []);
  console.log('PASS: immediate connection intent, slow history/start feedback, stale error suppression and view-bound restrained notifications');
} finally {
  releaseHistory?.(); releaseStart?.(); releaseError?.();
  await browser?.close(); server.kill(); await once(server, 'exit').catch(() => {});
  await fs.rm(dir, { recursive: true, force: true });
}
