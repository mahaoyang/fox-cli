import assert from 'node:assert/strict';
import path from 'node:path';
import { startFox } from './fox-fixture.mjs';

const { browser, base, api, close } = await startFox();
try {
  const profiles = [];
  for (const name of ['a', 'b', 'c']) profiles.push((await api('instances', { provider: 'codex', name, codexPath: path.resolve('test/fixtures/codex.mjs') })).instance);
  for (let i = 0; i < 3; i++) await api(`instances/${profiles[0].id}/sessions`, {});
  await api(`instances/${profiles[1].id}/sessions`, {});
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
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * 0.8, { steps: 25 });
  await page.waitForTimeout(300);
  await page.mouse.up();
  const dragged = [initial[1], initial[2], initial[0], initial[3], created];
  assert.deepEqual(await order(), dragged, 'manual drag reorders tabs');
  const strip = page.locator('#session-tabs');
  assert.ok(await strip.evaluate(box => {
    box.style.maxHeight = '80px';
    box.scrollTop = 0;
    return box.scrollHeight > box.clientHeight;
  }));
  const renamed = await page.request.patch(base + '/api/instances/' + profiles[0].id + '/session-title', {
    data: { sessionId: await tabs.first().getAttribute('data-tab-session'), title: '后台改名' },
  });
  assert.ok(renamed.ok());
  await tabs.first().getByText('后台改名').waitFor({ state: 'attached' });
  assert.equal(await strip.evaluate(box => box.scrollTop), 0, 'metadata updates preserve manual scroll');
  await strip.evaluate(box => box.style.removeProperty('max-height'));
  await openAccounts();
  await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
  const directory = page.locator('#open-session-directory');
  const focus = index => page.locator(`#instance-list .profile-select[data-id="${profiles[index].id}"]`).click();
  await focus(2);
  assert.ok(await directory.isDisabled(), 'account without sessions cannot open the active chat directory');
  assert.equal(await page.locator('#session-tabs > .active').getAttribute('data-key'), created);
  await focus(0);
  assert.ok(await directory.isEnabled());
  async function reorder(selector, attribute, saveRoute) {
    const rows = page.locator(`${selector} > .instance-item`);
    const before = await rows.evaluateAll((items, attr) => items.map(item => item.getAttribute(attr)), attribute);
    const selectedBefore = await page.locator(`${selector} > .active`).getAttribute(attribute);
    await rows.first().hover();
    assert.equal(await rows.first().locator('.sort-handle').count(), 0, 'the whole row is the drag target');
    const handle = await rows.first().locator('.instance-item-copy').boundingBox();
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
    await tab.click({ button: 'right' });
    await page.locator('#session-tab-menu [data-action=close]').click();
    await tab.waitFor({ state: 'detached' });
    assert.deepEqual(await order(), remaining, 'closing only removes the requested tab');
    assert.equal(await page.locator('#session-tabs > .active').getAttribute('data-key'), active);
  }
  await closeTab(dragged[1], [dragged[0], ...dragged.slice(2)], created);
  await closeTab(created, [dragged[0], dragged[2], dragged[3]], dragged[3]);
  await closeTab(dragged[3], [dragged[0], dragged[2]], dragged[2]);
  await tabs.first().click();
  await closeTab(dragged[0], [dragged[2]], dragged[2]);
  // History rows drag by the whole row; search results keep their match order.
  await page.locator('#delete-chat').click();
  const history = page.locator('#history-recent-list > .history-row');
  await history.nth(2).waitFor();
  const historyOrder = () => history.evaluateAll(rows => rows.map(row => row.dataset.key));
  async function dragHistory() {
    const start = await history.first().locator('.history-info').boundingBox(), end = await history.nth(2).boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height * 0.8, { steps: 25 });
    await page.waitForTimeout(300);
    await page.mouse.up();
    await page.waitForTimeout(50);
  }
  if (process.env.FOX_SCREENSHOT_DIR) { await history.first().hover(); await page.screenshot({ path: path.join(process.env.FOX_SCREENSHOT_DIR, 'history.png') }); }
  const closed = await historyOrder();
  await dragHistory();
  const sorted = [closed[1], closed[2], closed[0], ...closed.slice(3)];
  assert.deepEqual(await historyOrder(), sorted, 'dragging a history row reorders it');
  await page.locator('#history-search').fill('a');
  const matches = await historyOrder();
  assert.ok(matches.length > 2);
  await dragHistory();
  assert.deepEqual(await historyOrder(), matches, 'search results cannot be dragged');
  await page.locator('#history-search').fill('');
  assert.deepEqual(await historyOrder(), sorted, 'the manual order returns after a search');
  await history.first().locator('[data-preview]').click();
  await page.locator('#history-preview-modal').waitFor();
  console.log('PASS: tab order across creation, drag, account reorder, reload and closing foreground/background tabs, and history row drag');
} finally {
  await close();
}
