import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-first-message-'));
let base;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DATA_DIR: data, PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
try {
  const [ready] = await once(server.stdout, 'data');
  base = 'http://127.0.0.1:' + String(ready).match(/FOX_READY:(\d+)/)[1];
  const response = await fetch(`${base}/api/instances`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '首条消息', simulation: true, settings: { model: 'simulation', reasoningEffort: 'high', autoCompact: true, threshold: 67, trustAllTools: false } }) });
  assert.ok(response.ok);
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage(), errors = [], prompts = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/prompt', async route => { prompts.push(route.request().postDataJSON()); await route.continue(); });
  // Failure must preserve the draft and permit a retry.
  await page.route('**/sessions', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '创建失败测试' }) }));
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
  let snapshot = await (await fetch(`${base}/api/state`)).json();
  assert.equal(snapshot.instances[0].conversations.length, 0, 'connecting a profile must not create an empty session');
  const otherResponse = await fetch(`${base}/api/instances`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '切换配置', simulation: true }) });
  const other = (await otherResponse.json()).instance;
  await page.reload();
  await page.locator('#account-select').click();
  await page.locator('#target-menu').getByRole('button', { name: other.name, exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#top-instance').textContent === '切换配置' && document.querySelector('#status-chip').textContent.includes('已连接'));
  snapshot = await (await fetch(`${base}/api/state`)).json();
  assert.equal(snapshot.instances.find(item => item.id === other.id).conversations.length, 0);
  await page.locator('#account-select').click();
  await page.locator('#target-menu').getByRole('button', { name: '首条消息', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#top-instance').textContent === '首条消息' && document.querySelector('#status-chip').textContent.includes('已连接'));
  await page.locator('#prompt-input').fill('自动创建后直接发送');
  await page.locator('#prompt-input').press('Enter');
  await page.waitForFunction(() => document.body.textContent.includes('自动创建会话失败'));
  assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), '自动创建后直接发送');
  await page.unroute('**/sessions');
  let creation;
  await page.route('**/sessions', async route => {
    creation = route.request().postDataJSON();
    const response = await route.fetch();
    // Let the SSE status arrive before the creation acknowledgement.
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), '自动创建后直接发送');
    await route.fulfill({ response });
  });
  const firstSent = page.waitForResponse(response => response.url().endsWith('/prompt'));
  await page.locator('#prompt-input').press('Enter');
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('自动创建后直接发送'));
  await firstSent;
  assert.equal(prompts.length, 1);
  assert.equal(creation.settings.model, 'simulation');
  assert.equal(creation.settings.reasoningEffort, 'high');
  const state = await (await fetch(`${base}/api/state`)).json();
  const entry = state.instances[0].conversations[0];
  assert.equal(prompts[0].sessionId, entry.sessionId);
  assert.equal(entry.session.configOptions.find(o => o.id === 'reasoning_effort').currentValue, 'high');
  assert.equal(entry.workState.autoCompact, true);
  assert.equal(entry.workState.threshold, undefined);
  assert.equal(entry.trustAllTools, false);
  assert.equal(await page.locator('#compact-threshold-display').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#compact-threshold').inputValue(), '80');
  assert.equal(await page.locator('#prompt-input').evaluate(element => element.value), '');
  await page.unroute('**/sessions');
  // Dialog creation must submit the same full snapshot as automatic creation.
  const automaticRequest = creation;
  await page.route('**/sessions', async route => { creation = route.request().postDataJSON(); await route.continue(); });
  await page.locator('#session-tab-new').click();
  await page.locator('#session-create').click();
  await page.waitForFunction(() => document.querySelector('#session-modal').classList.contains('hidden'));
  assert.deepEqual(creation, { ...automaticRequest, sourceSessionId: entry.sessionId });
  let current = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(current.instances[0].conversations[1].settings, entry.settings);

  // Wait for dialog navigation to persist before simulating the next startup.
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('fox:ui:active-tab'))?.sessionId === id, current.instances[0].conversations[1].sessionId);
  // Empty template choices remain CLI defaults in both paths, rather than
  // automatic creation borrowing model/effort from the connected runtime.
  await page.evaluate(async instanceId => {
    const { rememberBrowserPreference } = await import('/modules/preferences.js');
    rememberBrowserPreference('active-tab', JSON.stringify({ instanceId, sessionId: null }));
  }, other.id);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#top-instance').textContent === '切换配置' && document.querySelector('#status-chip').textContent.includes('已连接'));
  await page.locator('#prompt-input').fill('默认参数一致性');
  const sent = page.waitForResponse(response => response.url().endsWith('/prompt'));
  await page.locator('#prompt-input').press('Enter');
  await sent;
  const defaultAutomatic = creation;
  assert.equal(defaultAutomatic.settings.model, '');
  assert.equal(defaultAutomatic.settings.reasoningEffort, '');
  await page.locator('#session-tab-new').click();
  await page.locator('#session-create').click();
  await page.waitForFunction(() => document.querySelector('#session-modal').classList.contains('hidden'));
  assert.deepEqual(creation, { ...defaultAutomatic, sourceSessionId: prompts.at(-1).sessionId });
  current = await (await fetch(`${base}/api/state`)).json();
  const defaults = current.instances.find(item => item.id === other.id).conversations;
  assert.deepEqual(defaults[0].settings, defaults[1].settings);
  await page.locator('#account-open').click();
  await page.locator('#add-instance').click();
  await page.locator('#field-name').fill('新建配置自动连接');
  await page.locator('#field-simulation').check();
  await page.locator('#modal-save').click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  assert.match(await page.locator('#instance-title').textContent(), /新建配置自动连接/);
  assert.equal(await page.locator('#top-instance').textContent(), '切换配置');
  await page.locator('#connect-button').click();
  await page.waitForFunction(() => document.querySelector('#status-chip').textContent.includes('已连接'));
  assert.equal(await page.locator('#top-instance').textContent(), '切换配置');
  const createdProfile = (await (await fetch(`${base}/api/state`)).json()).instances.find(item => item.name === '新建配置自动连接');
  assert.equal(createdProfile.conversations.length, 0);
  assert.deepEqual(errors, []);
  console.log('PASS browser: empty profiles connect on selection without creating sessions; failed creation preserves draft; SSE before acknowledgement still sends first message once with displayed settings; automatic and dialog creation agree for explicit and CLI-default templates');
} finally {
  await browser?.close(); server.kill(); await once(server, 'exit'); await fs.rm(data, { recursive: true, force: true });
}
