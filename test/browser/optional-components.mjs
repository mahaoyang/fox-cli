import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-optional-components-'));
const componentIds = ['channel-bridge', 'compshare', 'xiangongyun', 'local-env', 'media-postprocess', 'fox-live', 'session-panels', 'storybook', 'flow', 'model-pricing', 'account-usage'];
let server, base, browser;

async function start(disabled = []) {
  server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, FOX_DESKTOP: '0', FOX_DATA_DIR: directory, PORT: '0', HOST: '127.0.0.1', FOX_DISABLED_COMPONENTS: disabled.join(',') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  for await (const chunk of server.stdout) {
    const port = String(chunk).match(/FOX_READY:(\d+)/)?.[1];
    if (port) {
      base = `http://127.0.0.1:${port}`;
      return;
    }
  }
  throw new Error('Backend exited before it was ready');
}

async function stop() {
  if (!server || server.exitCode !== null) return;
  const exited = once(server, 'exit');
  server.kill();
  await exited;
}

async function request(route, method = 'GET', body) {
  const response = await fetch(base + route, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

try {
  await start();
  const { instance } = await request('/api/instances', 'POST', { name: '组件隔离', simulation: true });
  const profile = `/api/instances/${instance.id}`;
  const { sessionId } = await request(`${profile}/sessions`, 'POST', {});
  const channel = { channelId: 'test-channel' };
  const initial = await request(`${profile}/work-state`, 'PATCH', { sessionId, value: { mounts: { channel } } });
  const savedChannel = initial.workState.mounts.contexts['channel-bridge'];
  assert.equal(savedChannel.channelId, channel.channelId);
  await request(`${profile}/prompt`, 'POST', { sessionId, text: '组件开关前的历史' });
  await stop();

  await start(componentIds);
  assert.deepEqual(await request('/api/components'), Object.fromEntries(componentIds.map(id => [id, false])));
  for (const [route, method] of [
    ['/api/channels/status', 'GET'], ['/api/codex-prices', 'GET'], [`${profile}/live?sessionId=${sessionId}`, 'GET'], [`${profile}/usage`, 'POST'],
  ]) {
    assert.equal((await fetch(base + route, { method })).status, 404);
  }

  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage(), pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(base);
  await page.locator('#messages').getByText('组件开关前的历史', { exact: true }).first().waitFor();
  assert.equal(await page.locator('#flow-toggle, #storybook-toggle, #channels-open, #cloud-providers-section, #credit-usage, .profile-refresh').count(), 0);
  await page.locator('#account-open').click();
  await page.locator('#instance-title').getByText('组件隔离', { exact: true }).waitFor();
  await page.locator('#accounts-close').click();

  await page.route('**/files?sessionId=*', async route => {
    if (route.request().method() === 'POST') await new Promise(resolve => setTimeout(resolve, 350));
    await route.continue();
  });
  const input = page.locator('#prompt-input');
  await input.fill('组件关闭后走队列发送');
  await input.evaluate(element => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['core upload'], 'core-note.txt', { type: 'text/plain' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  const wake = page.waitForResponse(response => response.url().endsWith('/queue') && response.request().postDataJSON()?.action === 'wake');
  await input.press('Tab');
  await wake;
  await page.locator('#messages .message.user').filter({ hasText: '组件关闭后走队列发送' }).getByText('core-note.txt').waitFor();
  const saved = await request(`${profile}/work-state`, 'PATCH', { sessionId, value: { mounts: { selectedTools: [] } } });
  assert.deepEqual(saved.workState.mounts.contexts['channel-bridge'], savedChannel);
  await page.goto('about:blank');
  await stop();

  await start();
  await page.goto(base);
  await page.locator('#messages .message.user').filter({ hasText: '组件关闭后走队列发送' }).waitFor();
  const toolbar = page.locator('#storybook-toggle, #flow-toggle, #fox-live-toggle');
  assert.equal(await toolbar.count(), 0);
  assert.equal((await fetch(base + `${profile}/live?sessionId=${sessionId}`)).status, 404);
  for (const [id, selector] of [['storybook', '#storybook-toggle'], ['fox-live', '#fox-live-toggle'], ['flow', '#flow-toggle']]) {
    await page.locator('#runtime-open').click();
    const toggle = page.locator(`[data-session-component="${id}"]`);
    assert.equal(await toggle.isChecked(), false);
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings') && response.request().method() === 'PATCH');
    await toggle.check();
    assert.ok((await saved).ok());
    await page.locator('#session-components-reload').click();
    await page.locator(selector).waitFor();
    assert.equal(await toolbar.count(), 1);
    assert.equal((await fetch(base + `${profile}/live?sessionId=${sessionId}`)).status, id === 'fox-live' ? 200 : 404);
    await request('/api/settings', 'PATCH', { sessionComponents: { [id]: false } });
    await page.reload();
    await page.locator('#messages .message.user').filter({ hasText: '组件关闭后走队列发送' }).waitFor();
    assert.equal(await toolbar.count(), 0);
  }
  await request('/api/settings', 'PATCH', { sessionComponents: { flow: true } });
  await page.route('**/components/session-panels.js', route => route.abort());
  await page.goto(base);
  await page.locator('#messages .message.user').filter({ hasText: '组件关闭后走队列发送' }).waitFor();
  assert.equal(await page.locator('#flow-toggle').count(), 0, 'failed module import leaves the core view available');
  assert.equal(await page.locator('#credit-usage').count(), 1, 'a failed component does not affect other components');
  await page.unroute('**/components/session-panels.js');
  await page.reload();
  await page.locator('#flow-toggle').waitFor();
  await page.locator('#messages .message.user').filter({ hasText: '组件开关前的历史' }).waitFor();
  assert.deepEqual(pageErrors, []);
  console.log('PASS: disabled components and failed module loading preserve core accounts, history, attachments, queue execution and persisted component selection');
} finally {
  await browser?.close();
  await stop();
  await fs.rm(directory, { recursive: true, force: true });
}
