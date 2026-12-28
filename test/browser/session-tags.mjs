import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

const { browser, base, api, close } = await startFox();
try {
  const { instance } = await api('instances', { name: '模拟', simulation: true });
  const path = 'instances/' + instance.id;
  const rows = [];
  for (const title of ['下载器', '视频新闻', '未分类']) {
    const { sessionId } = await api(path + '/sessions', {});
    await api(path + '/session-title', { title, sessionId }, 'PATCH');
    rows.push({ sessionId, profileId: instance.id });
  }
  const page = await browser.newPage({ viewport: { width: 1500, height: 850 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  const tab = i => page.locator('[data-tab-session="' + rows[i].sessionId + '"]');
  const panel = page.locator('.tag-panel');
  const trigger = page.locator('#session-tag-filter');
  async function checkFilterAlignment() {
    const button = await trigger.boundingBox();
    const icon = await trigger.locator('svg').boundingBox();
    const search = await page.locator('#session-search').boundingBox();
    assert.equal(icon.x + icon.width / 2, button.x + button.width / 2);
    assert.equal(icon.y + icon.height / 2, search.y + search.height / 2);
  }
  const click = name => panel.getByRole('button', { name, exact: true }).click();
  const toggle = name => panel.getByRole('switch', { name, exact: true });
  const visible = page.locator('.session-tab:not(.hidden)');
  await tab(0).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '会话标签' }).click();
  for (const text of ['工程', '资讯']) {
    await panel.getByLabel('新标签名称').fill(text);
    await click('新建并添加');
    await toggle(text).waitFor();
    assert(await toggle(text).isChecked());
  }
  await toggle('资讯').uncheck();
  await page.waitForFunction(() => document.querySelector('.tab-tags').textContent === '工程');
  await toggle('资讯').check();
  await page.waitForFunction(() => document.querySelector('.tab-tags').textContent === '工程 +1');
  await click('完成');
  assert.equal(await tab(0).locator('.tab-tags').textContent(), '工程 +1');
  assert.equal(await tab(0).locator('.tab-label').textContent(), '下载器');
  const { tags } = await api('session-tags');
  await api('session-tags', { action: 'tagAdd', ...rows[1], tagId: tags[1].id });
  await tab(1).getByText('资讯').waitFor();
  const second = await browser.newPage();
  await second.goto(base);
  await second.locator('.tab-tags').getByText('工程').waitFor();
  await checkFilterAlignment();
  await trigger.click();
  await trigger.click();
  await panel.waitFor({ state: 'hidden' });
  await trigger.click();
  await toggle('工程').check();
  assert.equal(await visible.count(), 1);
  await toggle('资讯').check();
  assert.equal(await visible.count(), 2);
  await checkFilterAlignment();
  await page.locator('#session-search').fill('下载器');
  assert.equal(await visible.count(), 1);
  await page.locator('#session-search').fill('');
  await page.keyboard.press('Escape');
  await trigger.click();
  await click('清除筛选');
  await toggle('无标签').check();
  assert.equal(await visible.count(), 1);
  assert(await tab(2).isVisible());
  await click('清除筛选');
  await click('管理标签');
  await panel.getByText('工程', { exact: true }).click();
  await panel.getByLabel('标签名称', { exact: true }).fill('研发');
  await click('改名');
  await tab(0).getByText('研发').waitFor();
  await second.locator('.tab-tags').getByText('研发').waitFor();
  await second.close();
  await panel.getByText('研发', { exact: true }).click();
  await click('合并到…');
  await click('资讯');
  await click('确认合并');
  await tab(0).getByText('资讯').waitFor();
  assert.equal(await tab(0).locator('.tab-tags').textContent(), '资讯');
  await panel.getByText('资讯', { exact: true }).click();
  await click('删除标签');
  await click('确认删除');
  await page.locator('.tag-panel .tag-rows:empty').waitFor({ state: 'attached' });
  assert.equal(await visible.count(), 3);
  assert.equal(await page.locator('.tab-tags:not(:empty)').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS browser: tagging, live updates, multi-select switches, search, rename, merge and delete');
} finally { await close(); }
