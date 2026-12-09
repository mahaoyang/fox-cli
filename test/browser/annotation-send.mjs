import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { draftCites, citeToken } from '../../shared/contracts/flow-cites.js';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-annotation-send-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
try {
  const [ready] = await once(server.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  const request = async (url, body) => {
    const response = await fetch(base + url, body === undefined ? {} : { method: url.endsWith('work-state') ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${url}: ${response.status}`); return response.json();
  };
  const { instance } = await request('/api/instances', { name: 'Annotation', simulation: true });
  const settings = await fetch(base + '/api/settings', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionComponents: { flow: true } }),
  });
  assert.ok(settings.ok);
  const created = await request(`/api/instances/${instance.id}/sessions`, {});
  const sessionId = created.sessionId;
  const note = { id: 'note', graph: '旧图', graphId: 'old', nodeId: 'n', label: '截图', instruction: '完整中文批注' };
  await request(`/api/instances/${instance.id}/work-state`, { sessionId, value: { draft: '正文', annotations: [note] } });
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage(), errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  let mode = 'fail', release;
  await page.route('**/api/instances/*/prompt', async route => {
    requests.push(route.request().postDataJSON());
    if (mode === 'fail') return route.fulfill({ status: 503, json: { error: '测试失败，保留草稿' } });
    if (mode === 'delay') await new Promise(resolve => { release = resolve; });
    return route.fulfill({ json: { result: { stopReason: 'end_turn' } } });
  });
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#prompt-input').value === '正文');
  const input = page.locator('#prompt-input');
  await input.press('Enter');
  await page.getByText('请求失败：测试失败，保留草稿', { exact: true }).waitFor();
  assert.equal(await input.evaluate(el => el.value), '正文');
  assert.equal(draftCites(await page.locator('[data-annotation-projection]').getAttribute('data-token'))[0].instruction, '完整中文批注');
  assert.equal(draftCites(requests[0].text)[0].instruction, '完整中文批注');
  mode = 'delay';
  await input.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.message.user').length >= 2);
  // Wait for the transport, rather than assuming a render means a request was sent.
  for (let i = 0; !release && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(release);
  assert.equal(await input.evaluate(el => el.value), '', 'ordinary send clears the body before the reply finishes');
  assert.equal(await page.locator('[data-annotation-projection]').count(), 0, 'sent annotations detach before the reply finishes');
  assert.equal(draftCites(requests.at(-1).text)[0].instruction, '完整中文批注');
  await input.fill('发送期间新增正文' + citeToken({ title: '旧图', items: [{ ...note, id: 'new-note', instruction: '发送期间修改批注' }] }));
  await page.locator('[data-annotation-projection]').waitFor();
  await page.locator('#prompt-input').focus();
  release();
  await page.waitForFunction(() => !document.querySelector('#cancel-reply').classList.contains('hidden') === false);
  assert.equal(await input.evaluate(el => el.value), '发送期间新增正文');
  assert.equal(draftCites(await page.locator('[data-annotation-projection]').getAttribute('data-token'))[0].instruction, '发送期间修改批注');
  // Persistence is server-backed, not an in-memory panel cache.
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#prompt-input').value === '发送期间新增正文');
  assert.equal(draftCites(await page.locator('[data-annotation-projection]').getAttribute('data-token'))[0].instruction, '发送期间修改批注');
  mode = 'success';
  const sent = page.waitForRequest(request => request.url().endsWith('/prompt') && request.method() === 'POST');
  await input.press('Enter');
  await page.waitForFunction(() => document.querySelector('#prompt-input').value === '' && !document.querySelector('[data-annotation-projection]'));
  assert.equal(draftCites((await sent).postDataJSON().text)[0].instruction, '发送期间修改批注');
  // Hold a reply so the annotation-only submission must go through the queue.
  mode = 'delay';
  release = null;
  await input.fill('占用当前会话');
  await input.press('Enter');
  await page.locator('#cancel-reply').waitFor({ state: 'visible' });
  for (let i = 0; !release && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(release);
  // Annotation-only queueing uses a durable, immutable encoded snapshot.
  await input.fill(citeToken({ title: '旧图', items: [note] }));
  await page.locator('[data-annotation-projection]').waitFor();
  assert.equal(await input.evaluate(el => el.value), '', 'legacy inline token migrates out of the body');
  await request(`/api/instances/${instance.id}/queue`, { sessionId, action: 'pause' });
  await input.press('Enter');
  await page.waitForFunction(() => !document.querySelector('[data-annotation-projection]') && document.querySelectorAll('.queue-row').length === 1);
  release();
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('.queue-row').length === 1);
  assert.equal(await page.locator('[data-annotation-projection]').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS browser app: failed send retains drafts, immutable delayed snapshot, concurrent edits survive, reload, successful consumption and annotation-only durable queue');
} finally {
  await browser?.close();
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  await fs.rm(data, { recursive: true, force: true, maxRetries: 10 });
}
