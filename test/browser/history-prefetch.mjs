import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { waitForAsync } from './wait-for-async.mjs';
import { acquireBrowser } from './fox-fixture.mjs';
const dir = await mkdtemp(join(tmpdir(), 'fox-history-prefetch-'));
let server, lease, base;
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
  const background = [];
  for (let i = 0; i < 4; i++) background.push((await api(route + '/sessions', {})).sessionId);
  const short = await api(route + '/sessions', {});
  await api(route + '/prompt', { sessionId: short.sessionId, text: 'short history' });
  const long = await api(route + '/sessions', {});
  await api(route + '/select-session', { sessionId: short.sessionId, connect: false });
  await stop();
  const db = new DatabaseSync(join(dir, 'sessions.sqlite'));
  const events = Array.from({ length: 30000 }, (_, index) => ({ sessionId: long.sessionId, update: {
    ...(index % 2 ? { sessionUpdate: 'agent_message_chunk', messageId: `reply-${index}` } : { sessionUpdate: 'user_message_chunk' }), content: { type: 'text', text: `message ${index}: ${'x'.repeat(140)}` },
  } }));
  db.prepare('UPDATE conversations SET events=? WHERE profile=? AND session=?').run(JSON.stringify(events), instance.id, long.sessionId);
  db.close();

  await start();
  lease = await acquireBrowser();
  const page = await lease.browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /ReferenceError|TypeError|SyntaxError/.test(message.text())) errors.push(message.text());
  });
  const prefetches = [];
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.endsWith('/session-transcript') && url.searchParams.has('before')) prefetches.push(response);
  });
  await page.goto(base);
  await page.getByText('short history', { exact: true }).waitFor();
  // Two event streams and four synchronous turns used to exhaust Chromium's
  // per-origin HTTP/1.1 connections, blocking history, creation and sending.
  const accepted = [];
  page.on('response', response => {
    if (response.url().endsWith('/prompt')) accepted.push(response.status());
  });
  await page.evaluate(async ({profile, background}) => {
    const {runPrompt} = await import('/features/composer/prompt-request.js');
    window.backgroundTurns = Promise.allSettled(background.map(sessionId =>
      runPrompt(profile, {sessionId, text:'background', queued:true, requestId:crypto.randomUUID()})));
  }, {profile:instance.id, background});
  await waitForAsync(page, async () => (await (await fetch('/api/state')).json()).instances[0].activeSessionIds.length === 4, null, {timeout:3000});
  assert.deepEqual(accepted, [202,202,202,202]);
  // Chromium's Resource Timing buffer can already be full after the module graph loads.
  const bufferFilled = page.waitForResponse(response => prefetches.length === 2 && response === prefetches[1]);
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
  assert.equal(await (await bufferFilled).finished(), null);
  assert.equal(prefetches.length, 2, 'the buffer fills two pages before scrolling');
  assert.equal(await page.getByText(/^message 29872:/).count(), 0, 'prefetch leaves the older page offscreen');
  const box = page.locator('#messages');
  // Finish rendering the local window first. A slow refill must not trigger
  // another scroll that consumes a second buffered page.
  const scrollToTop = () => box.evaluate(node => {
    node.scrollTop = 0;
    node.dispatchEvent(new Event('scroll'));
  });
  let localStart = Number(await box.getAttribute('data-history-start'));
  while (localStart > 0) {
    await scrollToTop();
    await page.waitForFunction(previous => {
      const node = document.querySelector('#messages');
      return !node.hasAttribute('aria-busy') && Number(node.dataset.historyStart) < previous;
    }, localStart);
    localStart = Number(await box.getAttribute('data-history-start'));
  }
  assert.equal(prefetches.length, 2, 'local scrolling does not consume a remote page');
  const refill = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.endsWith('/session-transcript') && url.searchParams.has('before');
  });
  await scrollToTop();
  await page.getByText(/^message 29872:/).waitFor();
  assert.ok((await refill).ok());
  assert.equal(prefetches.length, 3, 'consumption replenishes the next buffer');
  await page.locator('#session-tab-new').click();
  await page.locator('#session-modal').waitFor({state:'visible',timeout:1000});
  await page.locator('#session-create').click();
  await page.locator('.session-creating-overlay').waitFor({state:'hidden',timeout:2000});
  const sent = page.waitForResponse(response => response.url().endsWith('/prompt'), {timeout:2000});
  await page.locator('#prompt-input').fill('still responsive');
  await page.locator('#prompt-input').press('Enter');
  assert.equal((await sent).status(), 202);
  assert.equal((await api('state')).instances[0].activeSessionIds.length, 5);
  assert.deepEqual(errors, []);
  console.log(`PASS browser: 30,000-event session opens with 64 events and refills the two-page buffer (${initialBytes} bytes, ${firstVisibleMs.toFixed(0)}ms to visible including the Playwright click)`);
} finally {
  await lease?.releaseBrowser();
  await stop();
  await rm(dir, { recursive: true, force: true });
}
