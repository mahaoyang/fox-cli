import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const dir = await mkdtemp(join(tmpdir(), 'fox-background-tasks-browser-'));
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, FOX_DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', FOX_DESKTOP: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let browser;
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

  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let tasks = [{ toolCallId: 'preview', title: '预览', command: 'vite --port=5173', actions: ['output', 'stop'] }];
  let releaseSlow;
  const delayed = new Promise(resolve => { releaseSlow = resolve; });
  const operations = [];
  await page.route('**/background-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<button id="background-tasks" class="hidden"><span></span></button>',
  }));
  await page.route('**' + listPath + '*', async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      const session = new URL(request.url()).searchParams.get('sessionId');
      if (session === 'slow') { await delayed; await route.fulfill({ json: { tasks: [{ ...tasks[0], title: '旧会话任务' }] } }).catch(() => {}); return; }
      return route.fulfill({ json: { tasks } });
    }
    const operation = request.postDataJSON();
    operations.push(operation);
    if (operation.action === 'output') return route.fulfill({ json: { output: 'ready on 5173' } });
    tasks = [];
    return route.fulfill({ json: { stopped: true } });
  });
  await page.goto(base + '/background-fixture');
  await page.evaluate(async () => {
    window.renderBackgroundTasks = (await import('/modules/background-tasks.js')).createBackgroundTasksView();
  });
  const show = (sessionId, revision) => page.evaluate(({ profileId, sessionId, revision }) => {
    window.renderBackgroundTasks({ id: profileId, sessionId, status: 'running' }, revision);
  }, { profileId: instance.id, sessionId, revision });
  const slow = page.waitForRequest(request => request.url().endsWith('sessionId=slow'));
  await show('slow', 0);
  await slow;
  await show('current', 1);
  const trigger = page.getByRole('button', { name: '后台任务 1 个进行中' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '后台任务' });
  releaseSlow();
  await dialog.getByText('预览 · 5173', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '查看输出' }).click();
  await dialog.getByText('ready on 5173').waitFor();
  await dialog.getByRole('button', { name: '结束', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(operations.map(({ sessionId, action }) => [sessionId, action]), [['current', 'output'], ['current', 'stop']]);
  assert.deepEqual(errors, []);
  console.log('PASS browser: task list ignores obsolete sessions and supports output and targeted stop');
} finally {
  await browser?.close();
  if (server.exitCode == null) { const done = once(server, 'exit'); server.kill(); await done; }
  await rm(dir, { recursive: true, force: true });
}
