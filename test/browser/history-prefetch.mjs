import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const dir = await mkdtemp(join(tmpdir(), 'fox-history-prefetch-'));
let server, browser, base;
async function start() {
  server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, FOX_DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', FOX_DESKTOP: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [ready] = await once(server.stdout, 'data');
  base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
}
async function stop() {
  if (!server || server.exitCode != null) return;
  const done = once(server, 'exit');
  server.kill();
  await done;
}
async function api(path, body) {
  const response = await fetch(base + '/api/' + path, body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : undefined);
  assert.ok(response.ok);
  return response.json();
}
try {
  await start();
  const { instance } = await api('instances', { name: '历史分页回归', simulation: true });
  const route = 'instances/' + instance.id;
  const short = await api(route + '/sessions', {});
  await api(route + '/prompt', { sessionId: short.sessionId, text: 'short history' });
  const long = await api(route + '/sessions', {});
  await api(route + '/select-session', { sessionId: short.sessionId, connect: false });
  await stop();
  const db = new DatabaseSync(join(dir, 'sessions.sqlite'));
  const events = Array.from({ length: 30000 }, (_, index) => ({ sessionId: long.sessionId, update: {
    sessionUpdate: 'user_message_chunk', content: { type: 'text', text: `message ${index}: ${'x'.repeat(140)}` },
  } }));
  db.prepare('UPDATE conversations SET events=? WHERE profile=? AND session=?').run(JSON.stringify(events), instance.id, long.sessionId);
  db.close();

  await start();
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const prefetches = [];
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.endsWith('/session-transcript') && url.searchParams.has('before')) prefetches.push(response);
  });
  await page.goto(base);
  await page.getByText('short history', { exact: true }).waitFor();
  const switchStarted = performance.now();
  const first = page.waitForResponse(response => response.url().endsWith('/select-session') &&
    response.request().postDataJSON()?.sessionId === long.sessionId && response.request().postDataJSON().connect === false);
  await page.locator(`[data-tab-session="${long.sessionId}"]`).click();
  const initial = await (await first).json();
  assert.equal(initial.events.length, 64);
  assert.equal(initial.historyBefore, 29936);
  await page.getByText(/^message 29999:/).waitFor();
  const firstVisibleMs = performance.now() - switchStarted;
  const initialBytes = Buffer.byteLength(JSON.stringify(initial));
  assert.ok(initialBytes < 32 * 1024, 'page transfer stays bounded');
  await page.waitForFunction(() => performance.getEntriesByType('resource').filter(e => e.name.includes('session-transcript') && e.name.includes('before=')).length === 2);
  assert.equal(prefetches.length, 2, 'the buffer fills two pages before scrolling');
  assert.equal(await page.getByText(/^message 29872:/).count(), 0, 'prefetch leaves the older page offscreen');
  const box = page.locator('#messages');
  for (let i = 0; i < 8 && prefetches.length < 3; i++) {
    await box.evaluate(node => { node.scrollTop = 0; node.dispatchEvent(new Event('scroll')); });
    await page.waitForTimeout(150);
  }
  assert.equal(prefetches.length, 3, 'consumption replenishes the next buffer');
  assert.deepEqual(errors, []);
  console.log(`PASS browser: 30,000-event session opens with 64 events and refills the two-page buffer (${initialBytes} bytes, ${firstVisibleMs.toFixed(0)}ms to visible including the Playwright click)`);
} finally {
  await browser?.close();
  await stop();
  await rm(dir, { recursive: true, force: true });
}
