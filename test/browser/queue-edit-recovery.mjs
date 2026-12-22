import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

// A failed release of the edit lock must not leave the queue stuck: pressing start retries it.
const { browser, base, api, close } = await startFox();
try {
  const { instance } = await api('instances', { name: '编辑恢复', simulation: true });
  const route = `instances/${instance.id}`;
  const { sessionId } = await api(route + '/sessions', {});
  await api(route + '/queue', { sessionId, action: 'pause' });
  await api(route + '/work-state', { sessionId, value: { queue: [{ id: 'edit-me', text: '旧内容' }], queueBase: [] } }, 'PATCH');
  const page = await browser.newPage();
  await page.goto(base);
  const row = page.locator('[data-queue-id="edit-me"]');
  await row.waitFor();
  let failed = 0;
  await page.route('**/queue', request => {
    if (request.request().postDataJSON()?.action !== 'finish-edit' || failed) return request.continue();
    failed++;
    return request.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"模拟断线"}' });
  });
  await row.locator('.queue-edit').dblclick();
  const editor = page.locator('.queue-editor');
  await editor.waitFor();
  await editor.fill('新内容');
  await editor.press('Enter');
  await page.locator('#queue-attention', { hasText: '模拟断线' }).waitFor();
  assert.equal(failed, 1);
  await page.locator('#queue-resume').click();
  let text;
  for (let n = 0; n < 200 && !text; n++) {
    await page.waitForTimeout(25);
    const { workState } = (await api('state')).instances[0].conversations.find(entry => entry.sessionId === sessionId);
    text = workState.queueRunning?.text;
  }
  assert.equal(text, '新内容', 'start releases the held edit and runs the edited text');
  console.log('PASS browser: a failed queue edit release is retried by pressing start');
} finally { await close(); }
