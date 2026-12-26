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
  const manager = page.locator(`[data-tab-session="${sessionId}"]`);
  const dot = manager.locator('.tab-dot');
  await dot.waitFor({ state: 'visible' });
  const readDot = () => dot.evaluate(node => {
    const style = getComputedStyle(node);
    const probe = document.createElement('span');
    probe.style.color = 'var(--bot-accent)';
    node.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return { color: style.backgroundColor, animation: style.animationName,
      accent, after: getComputedStyle(node.parentElement, '::after').content };
  });
  const idle = await readDot();
  assert.equal(idle.after, 'none');
  assert.equal(idle.animation, 'none');
  assert.equal(idle.color, idle.accent);
  await api(path + '/prompt', { sessionId, text: '检查状态', async: true });
  await manager.locator('.tab-dot[data-state=running]').waitFor();
  assert.equal((await readDot()).animation, 'tab-dot-breathe');
  assert.equal((await readDot()).color, idle.color);
  await manager.locator('.tab-dot:not([data-state=running])').waitFor();
  assert.equal((await readDot()).animation, 'none');
  await api('instances/' + expert.id + '/session-title', { sessionId: worker.sessionId, title: '跨账号剪辑' }, 'PATCH');
  await page.locator(`[data-tab-session="${worker.sessionId}"]`).getByText('跨账号剪辑').waitFor();
  // Simulate an AGY job until the panel's next refresh.
  await page.route('**/experts?*', async route => {
    const response = await route.fetch(), json = await response.json();
    json.roles[0].capabilities = { connected: true, client: 'antigravity', steer: false };
    json.roles[0].lastJob = { status: 'running', canSteer: false, canCancel: true };
    await route.fulfill({ response, json });
  }, { times: 1 });
  await menu(sessionId, '专家调度');
  await dialog.getByText('Antigravity · 不支持主 Bot 插话').waitFor();
  assert(await dialog.getByRole('button', { name: '插话' }).isDisabled());
  assert(await dialog.getByRole('button', { name: '排队' }).isEnabled());
  assert(await dialog.getByRole('button', { name: '停止' }).isVisible());
  await page.route('**/experts?*', async route => {
    const response = await route.fetch(), json = await response.json();
    Object.assign(json.roles[0], { canStart: false, blocked: '正在工作或有待发队列' });
    await route.fulfill({ response, json });
  }, { times: 1 });
  await dialog.getByText('正在工作或有待发队列').waitFor();
  assert(await dialog.getByRole('button', { name: '主 Bot 派发' }).isDisabled());
  assert(await dialog.getByRole('button', { name: '停止' }).isHidden());
  await dialog.getByText('模拟测试 · 支持主 Bot 插话').waitFor();
  await dialog.locator('[data-send]:enabled').waitFor();
  await dialog.getByText('负责视频剪辑', { exact: false }).waitFor();
  const queue = action => api('instances/' + expert.id + '/queue', { sessionId: worker.sessionId, action });
  await queue('pause');
  await dialog.getByText('暂存（队列已暂停）').waitFor();
  await dialog.getByLabel('任务或插话').fill('稍后再检查');
  await dialog.locator('[data-queue]').click();
  await dialog.getByText('排队中 · 稍后再检查', { exact: false }).first().waitFor();
  await dialog.getByRole('button', { name: '撤回' }).click();
  await dialog.locator('[data-pending] button').waitFor({ state: 'detached' });
  await queue('resume');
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
  assert.notEqual((await readDot()).color, idle.color);
  assert.equal(await page.locator('[data-main-bot=true] .tab-dot').evaluate(node => getComputedStyle(node).backgroundColor), idle.color);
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
    for (const item of json.instances) for (const row of item.conversations) {
      row.mainBot = false;
      if (row.sessionId === worker.sessionId) row.title = '旧标题';
    }
    await route.fulfill({ response, json });
  }, { times: 1 });
  await page.reload();
  await page.locator(`[data-tab-session="${worker.sessionId}"][data-main-bot=true]`).waitFor();
  await page.locator(`[data-tab-session="${worker.sessionId}"]`).getByText('跨账号剪辑').waitFor();
  await menu(worker.sessionId, '取消主 Bot');
  await page.locator('[data-main-bot=true]').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('PASS: expert setup, delegation, sender markers and reload');
} finally { await close(); }
