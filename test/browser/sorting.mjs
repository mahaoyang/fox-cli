import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-sort-ui-'));
const base = 'http://127.0.0.1:14232';
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: dir, PORT: '14232', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
const api = async (route, body) => {
  const response = await fetch(`${base}/api/${route}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await response.json(); assert.ok(response.ok, JSON.stringify(data)); return data;
};
try {
  await once(server.stdout, 'data');
  const profiles = [];
  for (const name of ['a', 'b', 'c']) profiles.push((await api('instances', { provider: 'codex', name, codexPath: path.resolve('test/fixtures/codex.mjs') })).instance);
  for (let i = 0; i < 3; i++) await api(`instances/${profiles[0].id}/sessions`, {});
  browser = await chromium.launch({ headless: true, ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await page.goto(base);
  await page.waitForSelector('#session-list .session-item');
  async function reorder(selector, attribute, saveRoute) {
    const rows = page.locator(`${selector} > button`);
    const before = await rows.evaluateAll((items, attr) => items.map(item => item.getAttribute(attr)), attribute);
    const selectedBefore = await page.locator(`${selector} > .active`).getAttribute(attribute);
    await rows.first().hover();
    await rows.first().locator('.sort-handle').click();
    assert.equal(await page.locator(`${selector} > .active`).getAttribute(attribute), selectedBefore, 'clicking a grip never selects its row');
    const handle = await rows.first().locator('.sort-handle').boundingBox();
    const target = await rows.last().boundingBox();
    const saved = page.waitForResponse(response => response.url().endsWith(saveRoute) && response.request().method() === 'PUT');
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, target.y + target.height / 2, { steps: 30 });
    await page.waitForTimeout(300);
    const collapsed = await page.locator(selector).evaluate(list => !!list.closest('.profiles-collapsed, .sessions-collapsed'));
    if (collapsed) {
      assert.equal(await page.locator('.sortable-fallback.collapsed-sort-item').count(), 1, 'floating copy retains collapsed layout');
      assert.equal(await page.locator('.sortable-fallback .instance-item-copy, .sortable-fallback .session-copy').isVisible(), false, 'floating copy hides expanded labels');
    }
    await page.mouse.up();
    assert.equal((await saved).status(), 200);
    assert.equal(await page.locator(`${selector} > .active`).getAttribute(attribute), selectedBefore, 'dropping never changes selection');
    const expected = [...before.slice(1), before[0]];
    assert.deepEqual(await rows.evaluateAll((items, attr) => items.map(item => item.getAttribute(attr)), attribute), expected);
    await page.reload();
    await page.waitForSelector(`${selector} > button`);
    assert.deepEqual(await rows.evaluateAll((items, attr) => items.map(item => item.getAttribute(attr)), attribute), expected, 'order survives reload');
  }
  await reorder('#session-list', 'data-session', '/session-order');
  await reorder('#instance-list', 'data-id', '/api/order/instances');
  await page.locator('#toggle-sessions').click();
  await page.locator('#collapse-profiles').click();
  for (const [selector, icon] of [['#session-list', '.session-icon'], ['#instance-list', '.instance-icon']]) {
    const row = page.locator(`${selector} > button`).first();
    const gripBox = await row.locator('.sort-handle').boundingBox();
    const iconBox = await row.locator(icon).boundingBox();
    assert.ok(gripBox.y >= iconBox.y + iconBox.height, 'collapsed grip does not overlap the selection icon');
  }
  await reorder('#session-list', 'data-session', '/session-order');
  await reorder('#instance-list', 'data-id', '/api/order/instances');
  // The icon still selects normally after a drag and reload.
  await page.locator('#instance-list > button').last().locator('.instance-icon').click();
  await page.waitForFunction(() => document.querySelector('#instance-list > button:last-child').classList.contains('active'));
  console.log('Profile and session handles reorder with real mouse input and persist after reload');
} finally {
  await browser?.close(); server.kill(); await once(server, 'exit'); await fs.rm(dir, { recursive: true, force: true });
}
