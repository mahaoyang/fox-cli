import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

// A message that arrives after the history was read but before the event stream opens must still appear.
const { browser, base, api, close } = await startFox();
try {
  const { instance } = await api('instances', { name: '事件流晚到', simulation: true });
  const { sessionId } = await api(`instances/${instance.id}/sessions`, {});
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let release, loaded = 0;
  await page.route('**/api/events/**', async route => {
    if (!release) await new Promise(resolve => { release = resolve; });
    await route.continue();
  });
  page.on('response', response => { if (response.url().endsWith('/select-session') && response.request().postDataJSON().connect) loaded++; });
  await page.goto(base);
  if (!loaded) await page.locator(`#session-tabs [data-tab-session="${sessionId}"]`).click();
  for (let i = 0; i < 200 && !(release && loaded); i++) await page.waitForTimeout(50);
  assert.ok(release && loaded, 'the session loads while its event stream is held');
  await api(`instances/${instance.id}/prompt`, { sessionId, text: '空档期消息' });
  assert.doesNotMatch(await page.locator('#messages').textContent(), /空档期消息/);
  release();
  await page.locator('#messages').getByText('空档期消息', { exact: true }).first().waitFor({ timeout: 8000 });
  assert.equal(await page.locator('#messages').getByText('空档期消息', { exact: true }).count(), 1);
  assert.deepEqual(errors, []);
  console.log('PASS browser: messages sent before the event stream opens are recovered');
} finally {
  await close();
}
