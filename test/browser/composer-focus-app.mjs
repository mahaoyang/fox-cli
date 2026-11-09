import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-focus-'));
const base = 'http://127.0.0.1:14238';
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PORT: '14238', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
try {
  for (let attempt = 0; ; attempt++) {
    try { if ((await fetch(base + '/api/state')).ok) break; } catch {}
    if (attempt === 100) throw new Error('server did not start');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const response = await fetch(base + '/api/instances', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Focus', simulation: true }) });
  assert.ok(response.ok);
  const { instance } = await response.json();
  const session = await fetch(`${base}/api/instances/${instance.id}/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.ok(session.ok);
  browser = await chromium.launch({ headless: true, executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.waitForFunction(() => !document.querySelector('#auto-resize').disabled && document.querySelector('#current-model').textContent !== '—');
  const focused = () => page.waitForFunction(() => document.activeElement.id === 'prompt-input');
  await page.locator('#prompt-input').fill('draft');
  await page.locator('#auto-resize').uncheck(); await focused();
  await page.keyboard.type(' after toggle');
  assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), 'draft after toggle');
  await page.locator('#auto-compact').check(); await focused();
  await page.locator('#compact-threshold-display').click();
  await page.locator('#compact-threshold').fill('75');
  await page.keyboard.press('Enter'); await focused();
  assert.equal(await page.locator('#compact-threshold-display').textContent(), '75%');
  await page.locator('#composer-defaults').click(); await focused();
  await page.locator('#current-model').click();
  await page.locator('#model-modal').waitFor({ state: 'visible' });
  await page.locator('[data-model]').first().click(); await focused();
  await page.locator('#current-model').click();
  await page.locator('#model-close').click(); await focused();
  await page.locator('#current-effort').click();
  await page.locator('#effort-menu [data-depth]').first().click(); await focused();
  await page.locator('#account-select').click();
  await page.locator('#target-menu [data-row]').first().click(); await focused();
  await page.keyboard.type(' done');
  assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), 'draft after toggle done');
  assert.deepEqual(errors, []);
  console.log('PASS browser: actual composer switches, threshold, defaults, model selection/close and account menu restore typing');
} finally {
  await browser?.close();
  const exited = once(server, 'exit'); server.kill(); await exited;
  await fs.rm(data, { recursive: true, force: true });
}
