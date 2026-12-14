import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-sort-ui-'));
let base;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
const api = async (route, body) => {
  const response = await fetch(`${base}/api/${route}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await response.json(); assert.ok(response.ok, JSON.stringify(data)); return data;
};
try {
  const [ready] = await once(server.stdout, 'data');
  base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  const profiles = [];
  for (const name of ['a', 'b', 'c']) profiles.push((await api('instances', { provider: 'codex', name, codexPath: path.resolve('test/fixtures/codex.mjs') })).instance);
  for (let i = 0; i < 3; i++) await api(`instances/${profiles[0].id}/sessions`, {});
  await api(`instances/${profiles[1].id}/sessions`, {});
  browser = await chromium.launch({ headless: true, ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  async function openAccounts() {
    const rows = page.locator('#instance-list .instance-item');
    await rows.first().waitFor({ state: 'attached' });
    await page.locator('#account-open').click();
    await rows.first().waitFor();
  }
  await page.goto(base);
  const tabs = page.locator('#session-tabs > .session-tab');
  const order = () => tabs.evaluateAll(items => items.map(item => item.dataset.key));
  await tabs.nth(3).waitFor();
  const initial = await order();
  await page.locator('#session-tab-new').click();
  await page.locator('#session-create').click();
  await tabs.nth(4).waitFor();
  await page.locator('#session-modal').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#session-tabs > .active') === document.querySelector('#session-tabs').lastElementChild);
  const created = await page.locator('#session-tabs > .active').getAttribute('data-key');
  assert.deepEqual(await order(), [...initial, created], 'new tabs append across accounts');
  const from = await tabs.first().boundingBox(), to = await tabs.nth(2).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width * 0.8, to.y + to.height / 2, { steps: 25 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  const dragged = [initial[1], initial[2], initial[0], initial[3], created];
  assert.deepEqual(await order(), dragged, 'manual drag reorders tabs');
  const strip = page.locator('#session-tabs');
  assert.ok(await strip.evaluate(box => {
    box.style.maxWidth = '150px';
    box.scrollLeft = 0;
    return box.scrollWidth > box.clientWidth;
  }));
  const renamed = await page.request.patch(base + '/api/instances/' + profiles[0].id + '/session-title', {
    data: { sessionId: await tabs.first().getAttribute('data-tab-session'), title: '后台改名' },
  });
  assert.ok(renamed.ok());
  await tabs.first().getByText('后台改名').waitFor({ state: 'attached' });
  assert.equal(await strip.evaluate(box => box.scrollLeft), 0, 'metadata updates preserve manual scroll');
  await strip.evaluate(box => box.style.removeProperty('max-width'));
  await openAccounts();
  await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
  async function reorder(selector, attribute, saveRoute) {
    const rows = page.locator(`${selector} > .instance-item`);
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
    await page.mouse.move(target.x + target.width * 0.85, target.y + target.height * 0.85, { steps: 30 });
    await page.mouse.move(target.x + target.width * 0.9, target.y + target.height * 0.85, { steps: 6 });
    await page.waitForTimeout(300);
    await page.mouse.up();
    assert.equal((await saved).status(), 200);
    assert.equal(await page.locator(`${selector} > .active`).getAttribute(attribute), selectedBefore, 'dropping never changes selection');
    const expected = [...before.slice(1), before[0]];
    assert.deepEqual(await rows.evaluateAll((items, attr) => items.map(item => item.getAttribute(attr)), attribute), expected);
    await page.reload();
    await openAccounts();
    assert.deepEqual(await rows.evaluateAll((items, attr) => items.map(item => item.getAttribute(attr)), attribute), expected, 'order survives reload');
  }
  await reorder('#instance-list', 'data-id', '/api/order/instances');
  assert.deepEqual(await order(), dragged, 'account sorting cannot reorder tabs after reload');
  // The icon still selects normally after a drag and reload.
  await page.locator('#instance-list > .instance-item').last().locator('.profile-select').click();
  await page.waitForFunction(() => document.querySelector('#instance-list > .instance-item:last-child').classList.contains('active'));
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.copiedCommand = text; } },
    });
  });
  await page.locator('.directory-menu > summary').click();
  await page.locator('#copy-cli').click();
  await page.waitForFunction(() => window.copiedCommand?.startsWith('cd -- '));
  assert.match(await page.evaluate(() => window.copiedCommand), /codex\.mjs/);
  await page.locator('#accounts-close').click();
  async function closeTab(key, remaining, active) {
    const tab = page.locator(`#session-tabs > [data-key="${key}"]`);
    await tab.hover();
    await tab.locator('.tab-close').click();
    await tab.waitFor({ state: 'detached' });
    assert.deepEqual(await order(), remaining, 'closing only removes the requested tab');
    assert.equal(await page.locator('#session-tabs > .active').getAttribute('data-key'), active);
  }
  await closeTab(dragged[1], [dragged[0], ...dragged.slice(2)], created);
  await closeTab(created, [dragged[0], dragged[2], dragged[3]], dragged[3]);
  await closeTab(dragged[3], [dragged[0], dragged[2]], dragged[2]);
  await tabs.first().click();
  await closeTab(dragged[0], [dragged[2]], dragged[2]);
  console.log('PASS: tab order across creation, drag, account reorder, reload and closing foreground/background tabs');
} finally {
  await browser?.close(); server.kill(); await once(server, 'exit'); await fs.rm(dir, { recursive: true, force: true });
}
