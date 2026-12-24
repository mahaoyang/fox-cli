import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

const { browser, base, api, close } = await startFox();
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const welcome = page.locator('.chat-welcome');
  await page.goto(base);
  await welcome.getByRole('button', { name: '配置账号' }).click();
  await page.locator('#accounts-close').click();

  await api('instances', { name: '初始页', simulation: true });
  await page.reload();
  await welcome.getByRole('button', { name: '历史会话' }).click();
  await page.locator('#history-close').click();
  for (const width of [1080, 390]) {
    await page.setViewportSize({ width, height: 710 });
    const layout = await page.evaluate(() => {
      const center = selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return rect.left + rect.width / 2;
      };
      const box = document.querySelector('#messages');
      return {
        offset: center('.welcome-art') - center('.composer'),
        overflow: box.scrollWidth - box.clientWidth,
      };
    });
    assert.ok(Math.abs(layout.offset) < 1, JSON.stringify(layout));
    assert.equal(layout.overflow, 0);
  }
  await welcome.getByRole('button', { name: '新建会话' }).click();
  await page.locator('#session-create').click();
  await page.locator('.empty-chat[data-mode="session"]').waitFor();
  assert.equal(await welcome.count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: welcome actions, layout and transition into an empty session');
} finally {
  await close();
}
