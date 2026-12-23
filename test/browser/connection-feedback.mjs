import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

const { base, api, browser, close } = await startFox();
let releaseHistory, releaseStart, releaseError;
try {
  const { instance: a } = await api('instances', { name: '慢连接', simulation: true });
  await api(`instances/${a.id}/sessions`, {});
  await api(`instances/${a.id}/stop`, {});
  const { instance: b } = await api('instances', { name: '另一配置', simulation: true });
  await api(`instances/${b.id}/sessions`, {});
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
  await page.evaluate(() => { window.notificationRequest = import('/core/api.js').then(async ({ api }) => { try { await api('/api/notification-test'); } catch (error) { (await import('/ui/dom.js')).toast(error); } }); });
  await errorPending;
  await page.locator(`#session-tabs [data-profile="${a.id}"]`).click();
  releaseError(); await page.evaluate(() => window.notificationRequest);
  assert.equal(await page.locator('#toast').isVisible(), false);
  await page.evaluate(async () => { const { toast } = await import('/ui/dom.js'); toast('必要错误'); toast('必要错误'); });
  assert.equal(await page.locator('#toast').innerText(), '必要错误');
  await page.locator('#runtime-open').click();
  await page.locator('#toast').waitFor({ state: 'hidden' });
  await page.locator('#runtime-close').click();
  assert.deepEqual(errors, []);
  console.log('PASS: immediate connection intent, slow history/start feedback, stale error suppression and view-bound restrained notifications');
} finally {
  releaseHistory?.(); releaseStart?.(); releaseError?.();
  await close();
}
