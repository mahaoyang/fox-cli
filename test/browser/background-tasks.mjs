import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { acquireBrowser } from './fox-fixture.mjs';
const dir = await mkdtemp(join(tmpdir(), 'fox-background-tasks-browser-'));
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, FOX_DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', FOX_DESKTOP: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let lease;
try {
  const [ready] = await once(server.stdout, 'data');
  const base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  const created = await fetch(base + '/api/instances', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '后台任务', simulation: true }),
  });
  const { instance } = await created.json();
  const listPath = '/api/instances/' + instance.id + '/background-task';
  const response = await fetch(base + listPath + '?sessionId=empty');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { tasks: [] });

  lease = await acquireBrowser();
  const page = await lease.browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let tasks = [{ toolCallId: 'preview', title: '预览', command: 'vite --port=5173', actions: ['output', 'stop'] }];
  let failList = false;
  let releaseSlow;
  const delayed = new Promise(resolve => { releaseSlow = resolve; });
  let releaseOutput;
  const delayedOutput = new Promise(resolve => { releaseOutput = resolve; });
  const operations = [];
  await page.route('**/background-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<button id="background-tasks" style="margin-top: 500px"><span></span></button>',
  }));
  await page.route('**' + listPath + '*', async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      const session = new URL(request.url()).searchParams.get('sessionId');
      if (session === 'slow') { await delayed; await route.fulfill({ json: { tasks: [{ ...tasks[0], title: '旧会话任务' }] } }).catch(() => {}); return; }
      if (failList) return route.fulfill({ status: 503, json: { error: '临时不可用' } });
      return route.fulfill({ json: { tasks } });
    }
    const operation = request.postDataJSON();
    operations.push(operation);
    if (operation.action === 'output') {
      if (operation.sessionId === 'offline') await delayedOutput;
      return route.fulfill({ json: { output: 'ready on 5173' } });
    }
    tasks = [];
    return route.fulfill({ json: { stopped: true } });
  });
  await page.goto(base + '/background-fixture');
  await page.addStyleTag({ url: '/ui/session-tools.css' });
  await page.evaluate(async () => {
    window.renderBackgroundTasks = (await import('/features/conversation/background-tasks.js')).createBackgroundTasksView(scope => { window.modelLock = scope; });
    window.renderBackgroundTasks(undefined, 0);
  });
  const dialog = page.getByRole('dialog', { name: '后台任务' });
  const close = { click: () => page.keyboard.press('Escape') }; // The compact popover has no close button.
  // Escape must cancel a pending pointer activation as well as an open panel.
  await page.locator('#background-tasks').click();
  await close.click();
  await page.waitForTimeout(320);
  assert.equal(await dialog.count(), 0);
  await page.getByRole('button', { name: '暂无后台任务' }).click();
  await dialog.getByText('暂无后台任务').waitFor();
  await close.click();
  const show = (sessionId, revision) => page.evaluate(({ profileId, sessionId, revision }) => {
    window.renderBackgroundTasks({ id: profileId, sessionId, status: 'running' }, revision);
  }, { profileId: instance.id, sessionId, revision });
  const slow = page.waitForRequest(request => request.url().endsWith('sessionId=slow'));
  await show('slow', 0);
  await slow;
  await show('current', 1);
  const trigger = page.getByRole('button', { name: '后台任务 1 个进行中' });
  await trigger.click();
  releaseSlow();
  await dialog.getByText('预览 · 5173', { exact: true }).waitFor();
  failList = true;
  await show('current', 2);
  await dialog.getByText('后台任务读取失败，请重新打开').waitFor();
  await dialog.getByText('预览 · 5173', { exact: true }).waitFor();
  await close.click();
  failList = false;
  await page.getByRole('button', { name: /后台任务读取失败/ }).click();
  await dialog.getByText('后台任务读取失败，请重新打开').waitFor({ state: 'hidden' });
  await dialog.getByRole('button', { name: '查看输出' }).click();
  await dialog.getByText('ready on 5173').waitFor();
  await dialog.getByRole('button', { name: '结束', exact: true }).click();
  await dialog.getByText('暂无后台任务').waitFor();
  await close.click();
  tasks = [{ toolCallId: 'late', title: '新后台任务', actions: ['stop'] }];
  await page.getByRole('button', { name: '暂无后台任务' }).click();
  await dialog.getByText('新后台任务', { exact: true }).waitFor();
  await close.click();
  tasks = [{
    toolCallId: 'fox-durable:preview', title: '持久预览', durable: true,
    source: '视频制作', environment: 'Ubuntu', status: 'running', actions: ['output', 'stop'],
  }];
  await page.evaluate(profileId => {
    window.renderBackgroundTasks({ id: profileId, sessionId: 'offline', status: 'stopped' }, 3);
  }, instance.id);
  await trigger.click();
  await dialog.getByText('持久预览', { exact: true }).waitFor();
  await dialog.getByText(/视频制作 · 运行中 · Ubuntu$/).waitFor();
  const titleBox = await dialog.getByText('持久预览', { exact: true }).boundingBox();
  const metaBox = await dialog.getByText(/视频制作 · 运行中/).boundingBox();
  assert.ok(metaBox.y >= titleBox.y + titleBox.height, 'metadata sits below the title instead of squeezing it');
  const outputRequested = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith(listPath));
  await dialog.getByRole('button', { name: '查看输出' }).click();
  await outputRequested;
  tasks = [{ ...tasks[0], status: 'completed', actions: ['output'] }];
  await dialog.getByText(/视频制作 · 已完成/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: '结束', exact: true }).count(), 0);
  releaseOutput();
  await dialog.getByText('ready on 5173').waitFor();
  assert.deepEqual(operations.map(({ sessionId, action }) => [sessionId, action]), [['current', 'output'], ['current', 'stop'], ['offline', 'output']]);
  assert.equal(await page.evaluate(() => window.modelLock), null);
  tasks = [{ toolCallId: 'claude-background:render', title: '渲染', actions: ['stop'] }];
  await show('render', 1);
  await page.waitForFunction(() => window.modelLock?.sessionId === 'render');
  tasks = [{ ...tasks[0], owner: { profileId: instance.id, sessionId: 'other' } }];
  await show('render', 2);
  await page.waitForFunction(() => window.modelLock === null);
  tasks = Array.from({ length: 5 }, (_, i) => ({ toolCallId: `many-${i}`, title: `任务${i}`, actions: ['stop'] }));
  tasks.push({ toolCallId: 'done', title: '历史任务', durable: true, status: 'completed', actions: ['output'] });
  await show('many', 1);
  await page.getByRole('button', { name: /后台任务/ }).click();
  await dialog.getByText('任务4', { exact: true }).waitFor();
  assert.equal(await dialog.getByText('历史任务').count(), 0);
  assert.equal(await page.locator('dialog').count(), 0, 'long lists scroll in the popover instead of opening a modal');
  await close.click();
  assert.deepEqual(errors, []);
  console.log('PASS browser: task list ignores obsolete sessions and supports output and targeted stop');
} finally {
  await lease?.releaseBrowser();
  if (server.exitCode == null) { const done = once(server, 'exit'); server.kill(); await done; }
  await rm(dir, { recursive: true, force: true });
}
