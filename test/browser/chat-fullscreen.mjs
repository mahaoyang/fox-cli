import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-fullscreen-'));
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: directory, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
try {
  const [ready] = await once(server.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  async function api(route, data) {
    const response = await fetch(base + '/api/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const result = await response.json(); assert.ok(response.ok, JSON.stringify(result)); return result;
  }
  const { instance } = await api('instances', { simulation: true, provider: 'codex' });
  await api(`instances/${instance.id}/sessions`, {});
  await api(`instances/${instance.id}/stop`, {});
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.locator('.session-tab.active[data-tab-session]').waitFor();
  const coversTopbar = () => page.evaluate(() => !!document.elementFromPoint(50, 15)?.closest('.chat-panel'));
  for (const width of [1400, 760]) {
    await page.setViewportSize({ width, height: 800 });
    await page.locator('.directory-menu').evaluate(details => { details.open = true; });
    await page.locator('#chat-fullscreen').press('Enter');
    await page.waitForFunction(() => document.querySelector('#chat-fullscreen').getAttribute('aria-pressed') === 'true');
    assert.equal(await coversTopbar(), true);
    assert.equal(await page.locator('.directory-menu').getAttribute('open'), null);
    assert.equal(await page.locator('#chat-fullscreen').getAttribute('aria-pressed'), 'true');
    const bounds = await page.locator('.chat-panel').boundingBox();
    assert.equal(bounds.x, 0); assert.equal(bounds.y, 0); assert.equal(bounds.width, width); assert.equal(bounds.height, 800);
    assert.equal(await page.evaluate(() => document.elementFromPoint(50, 15)?.closest('.workspace-head') !== null), false, 'management chrome cannot intercept fullscreen input');
    await page.keyboard.press('Escape');
    assert.equal(await coversTopbar(), false);
    assert.equal(await page.locator('#chat-fullscreen').getAttribute('aria-pressed'), 'false');
  }
  // Desktop reserves only its draggable window title bar, never the workspace header.
  await page.addStyleTag({ content: '.chat-panel.chat-fullscreen { top: 36px; height: calc(100dvh - 36px); }' });
  await page.locator('#chat-fullscreen').click();
  assert.equal((await page.locator('.chat-panel').boundingBox()).y, 36);
  assert.equal(await page.evaluate(() => !!document.elementFromPoint(50, 45)?.closest('.chat-panel')), true);
  await page.locator('#chat-fullscreen').click();
  assert.equal(await coversTopbar(), false);
  assert.deepEqual(errors, []);
  console.log('PASS browser: fullscreen hides all management chrome, closes menus, restores on Escape and preserves desktop titlebar offset');
} finally { await browser?.close(); server.kill(); await once(server, 'exit'); await fs.rm(directory, { recursive: true, force: true }); }
