import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

const { api, browser, base, close } = await startFox();
try {
  const { instance } = await api('instances', { name: '主控', simulation: true });
  const { instance: expert } = await api('instances', { name: '剪辑账号', simulation: true });
  const path = 'instances/' + instance.id;
  const { sessionId } = await api(path + '/sessions', { trustAllTools: true });
  const worker = await api('instances/' + expert.id + '/sessions', { trustAllTools: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base);
  const menu = async (sid, name) => {
    await page.locator(`[data-tab-session="${sid}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name }).click();
  };
  await menu(worker.sessionId, '会话说明');
  const dialog = page.locator('.expert-dialog');
  await dialog.getByLabel('会话说明').fill('负责视频剪辑\n先检查帧率');
  await dialog.getByText('保存说明').click();
  await dialog.waitFor({ state: 'detached' });
  await menu(sessionId, '设为主 Bot');
  await page.locator(`[data-tab-session="${sessionId}"][data-main-bot=true]`).waitFor();
  await menu(sessionId, '专家调度');
  await dialog.getByText('负责视频剪辑', { exact: false }).waitFor();
  await dialog.getByLabel('任务或插话').fill('检查分镜');
  await dialog.getByText('主 Bot 派发').click();
  await dialog.getByText('打开会话').waitFor();
  await page.locator(`[data-profile="${expert.id}"].session-tab`).waitFor();
  await dialog.getByText('打开会话').click();
  await page.locator('.message .main-bot-marker').waitFor();
  await page.reload();
  await page.locator('.message .main-bot-marker').waitFor();
  const { roles: [role] } = await api(path + '/experts?sessionId=' + sessionId);
  const wait = () => api(path + '/experts', { sessionId, action: 'wait', jobId: role.lastJob.jobId });
  while ((await wait()).status === 'running') {}
  await api('instances/' + expert.id + '/prompt', { sessionId: role.sessionId, text: '用户补充' });
  await page.locator('.message .user-marker:not(.main-bot-marker)').waitFor();
  const colors = await page.locator('.message .user-marker').evaluateAll(nodes => nodes.map(n => getComputedStyle(n).color));
  assert.equal(new Set(colors).size, 2);
  await menu(worker.sessionId, '设为主 Bot');
  await page.locator(`[data-tab-session="${worker.sessionId}"][data-main-bot=true]`).waitFor();
  assert.equal(await page.locator('[data-main-bot=true]').count(), 1);
  await menu(worker.sessionId, '会话说明');
  assert.equal(await dialog.getByLabel('会话说明').inputValue(), '负责视频剪辑\n先检查帧率');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  // A slow description read must not open over a later selection.
  const held = Promise.withResolvers(), started = Promise.withResolvers(), finished = Promise.withResolvers();
  await page.route('**/experts?*', async route => {
    const response = await route.fetch();
    started.resolve();
    await held.promise;
    await route.fulfill({ response });
    finished.resolve();
  }, { times: 1 });
  await menu(worker.sessionId, '会话说明');
  await started.promise;
  await page.locator(`[data-tab-session="${sessionId}"]`).click();
  await page.locator(`[data-tab-session="${sessionId}"].active`).waitFor();
  held.resolve();
  await finished.promise;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await dialog.count(), 0);

  // A new workspace subscription must repair a stale bootstrap snapshot.
  await page.route('**/api/state', async route => {
    const response = await route.fetch(), json = await response.json();
    for (const item of json.instances) for (const row of item.conversations) row.mainBot = false;
    await route.fulfill({ response, json });
  }, { times: 1 });
  await page.reload();
  await page.locator(`[data-tab-session="${worker.sessionId}"][data-main-bot=true]`).waitFor();
  await menu(worker.sessionId, '取消主 Bot');
  await page.locator('[data-main-bot=true]').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('PASS: expert setup, delegation, sender markers and reload');
} finally { await close(); }
