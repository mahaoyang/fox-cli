import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-handoff-browser-'));
const child = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, FOX_DATA_DIR: data, PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let browser;
try {
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Fox server did not start')), 10000);
    child.stdout.on('data', chunk => {
      const port = /FOX_READY:(\d+)/.exec(String(chunk))?.[1];
      if (port) { clearTimeout(timer); resolve(port); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Fox server exited with ${code}`)); });
  });
  const base = `http://127.0.0.1:${port}`;
  async function post(url, data) {
    const response = await fetch(base + url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  }
  const { instance: writer } = await post('/api/instances', { name: 'Writer', provider: 'kiro', simulation: true });
  const { instance: reviewer } = await post('/api/instances', { name: 'Reviewer', provider: 'codex', simulation: true });
  const { instance: peer } = await post('/api/instances', { name: 'Second Writer', provider: 'kiro', simulation: true });
  const { sessionId } = await post(`/api/instances/${writer.id}/sessions`, {});
  browser = await chromium.launch({ headless: true, executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  const source = page.locator(`#session-tabs [data-tab-session="${sessionId}"]`);
  const active = profile => page.locator(`#session-tabs [data-profile="${profile.id}"].active`);
  await source.click();
  await active(writer).waitFor();
  await page.route('**/api/state', route => route.abort());
  await page.locator('#cli-select').click();
  await page.locator('#target-menu button').filter({ hasText: 'Codex' }).click();
  await active(reviewer).waitFor();
  await source.click();
  await active(writer).waitFor();
  assert.equal(await active(writer).getAttribute('data-tab-session'), sessionId);
  await page.locator('#account-select').click();
  await page.locator('#target-menu button').filter({ hasText: 'Second Writer' }).click();
  await active(peer).waitFor();
  assert.equal(await page.locator('#session-tabs [role=tab]').count(), 3);
  assert.deepEqual(errors, []);
  console.log('PASS: composer cross-CLI, return through original tab and same-CLI account switch without a follow-up state fetch');
} finally {
  await browser?.close();
  if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
  await fs.rm(data, { recursive: true, force: true });
}
