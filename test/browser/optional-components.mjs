import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-optional-components-'));
// FOX_DATA_DIR does not redirect CLI credentials. Override inherited file paths
// even when a browser request is expected to be intercepted by Playwright.
const configRoot = path.join(directory, 'config');
const cloudEnv = {
  XDG_CONFIG_HOME: configRoot,
  COMPSHARE_CONFIG_FILE: path.join(configRoot, 'compshare', 'config.json'),
  XIANGONGYUN_CONFIG_FILE: path.join(configRoot, 'xiangongyun', 'config.json'),
  FISH_AUDIO_CONFIG_FILE: path.join(configRoot, 'fish-audio', 'config.json'),
  ELEVENLABS_CONFIG_FILE: path.join(configRoot, 'elevenlabs', 'config.json'),
  COMPSHARE_PUBLIC_KEY: '', COMPSHARE_PRIVATE_KEY: '',
  XIANGONGYUN_API_KEY: '', FISH_AUDIO_API_KEY: '', ELEVENLABS_API_KEY: '',
};
const componentIds = ['search-console', 'channel-bridge', 'compshare', 'xiangongyun', 'fish-audio', 'elevenlabs', 'featurize', 'github-radar', 'local-env', 'image-cli', 'media-postprocess', 'fox-live', 'session-panels', 'storybook', 'flow', 'model-pricing', 'account-usage'];
let server, base, browser;

async function start(disabled = []) {
  server = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, ...cloudEnv, FOX_DESKTOP: '0', FOX_DATA_DIR: directory, PORT: '0', HOST: '127.0.0.1', FOX_DISABLED_COMPONENTS: disabled.join(',') },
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
  const compshare = await request('/api/tools/compshare-config');
  assert.equal(compshare.configPath, cloudEnv.COMPSHARE_CONFIG_FILE);
  assert.equal(compshare.configured, false);
  const imageId = 'builtin:image-cli';
  const toolCatalog = await request('/api/tools');
  assert.deepEqual(toolCatalog.tools.slice(0, 2).map(tool => tool.id), ['builtin:local-env', imageId]);
  assert.ok(toolCatalog.defaultTools.includes(imageId));
  const { instance } = await request('/api/instances', 'POST', { name: '组件隔离', simulation: true });
  const profile = `/api/instances/${instance.id}`;
  const { sessionId } = await request(`${profile}/sessions`, 'POST', {});
  const channel = { channelId: 'test-channel' };
  const initial = await request(`${profile}/work-state`, 'PATCH', { sessionId, value: { mounts: { channel } } });
  assert.ok(initial.workState.mounts.selectedTools.includes(imageId));
  await request('/api/tools/defaults', 'PUT', { id: imageId, enabled: false });
  let savedChannel = initial.workState.mounts.contexts['channel-bridge'];
  assert.equal(savedChannel.channelId, channel.channelId);
  await request(`${profile}/prompt`, 'POST', { sessionId, text: '组件开关前的历史' });
  browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
  const mountPage = await browser.newPage();
  const transferPage = await browser.newPage();
  transferPage.on('dialog', dialog => dialog.accept());
  const fixture = { configured: true, source: 'file', mode: 'mcp', totalCount: 1, accounts: [{ id: 'sample', enabled: true, hasOAuth: true, label: 'Sample' }] };
  const exported = { mode: 'mcp', accounts: [{ id: 'sample', api_key: 'private', oauth: { refresh_token: 'sample-token' } }] };
  await transferPage.route('**/api/elevenlabs/accounts', route => route.fulfill({ json: fixture }));
  await transferPage.route('**/api/tools/*-config', route => route.fulfill({ json: { configured: false } }));
  await transferPage.route('**/api/tools/elevenlabs-config/export', route => route.fulfill({ json: exported }));
  await transferPage.route('**/api/tools/elevenlabs-config/import', route => route.fulfill({ json: fixture }));
  const startupErrors = [];
  transferPage.on('pageerror', error => startupErrors.push(error.message));
  await transferPage.goto(base);
  assert.ok(toolCatalog.tools.some(tool => tool.id === 'builtin:search-console' && tool.exists));
  await transferPage.locator('.gsc-provider').waitFor({ state: 'attached' });
  await transferPage.locator('#runtime-open').click();
  assert.deepEqual(await transferPage.locator('[data-settings-pane=general] .settings-section').evaluateAll(
    sections => sections.map(section => section.id)), ['app-update', 'desktop-appearance']);
  await transferPage.locator('[data-settings-tab=tools]').click();
  assert.ok(await transferPage.locator('[data-settings-pane=tools] > :last-child #video-tools-toggle').isVisible());
  assert.ok(await transferPage.locator('#global-tools-section').isHidden());
  await transferPage.locator('[data-settings-tab=cloud]').click();
  assert.ok(await transferPage.locator('.gsc-provider').isHidden());
  assert.equal(await transferPage.locator('#gsc-status').textContent(), '');
  await transferPage.locator('[data-settings-tab=tools]').click();
  await transferPage.locator('#video-tools-toggle').check();
  await transferPage.locator('[data-settings-tab=cloud]').click();
  await transferPage.locator('.gsc-provider').waitFor();
  await transferPage.locator('#gsc-status').filter({ hasText: '未授权' }).waitFor({ state: 'attached' });
  assert.deepEqual(await transferPage.locator('.cloud-provider-group').evaluateAll(groups => groups.map(group => [
    group.querySelector('h3').textContent, ...[...group.querySelectorAll('.cloud-provider-item')].map(item => item.id.replace('-config-section', '')),
  ])), [
    ['云算力', 'compshare', 'xiangongyun', 'featurize'],
    ['语音合成', 'elevenlabs', 'fish-audio'],
    ['数据与趋势', 'github-radar', 'search-console'],
  ]);
  await transferPage.locator('#fish-audio-save-btn').click();
  await transferPage.locator('#fish-audio-note.is-error').waitFor();
  // A bundle must not race an individual save or overwrite edits made after submission.
  const radar = transferPage.locator('#github-radar-config-section');
  const address = radar.locator('#github-radar-base-url');
  const ip = radar.locator('#github-radar-server-ip');
  const password = radar.locator('#github-radar-password');
  await address.fill('https://radar.example.test');
  await radar.locator('#github-radar-username').fill('sample');
  await password.fill('fake');
  const { promise: gate, resolve: releaseSave } = Promise.withResolvers();
  const saveRadar = transferPage.waitForRequest(req => req.url().endsWith('/github-radar-config') && req.method() === 'PUT');
  await transferPage.route('**/api/tools/github-radar-config', async route => {
    await gate;
    await route.fulfill({ json: { configured: true, source: 'file', configPath: 'fixture', baseUrl: 'https://radar.example.test' } });
  });
  let imports = 0;
  await transferPage.route('**/api/tools/github-radar-config/import', route => {
    imports++;
    return route.fulfill({ json: {} });
  });
  try {
    await radar.locator('#github-radar-save-btn').click();
    await saveRadar;
    await ip.fill('192.0.2.1');
    await transferPage.locator('#cloud-file').setInputFiles({
      name: 'bundle.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'fox-cloud-v1', providers: { 'github-radar': {} } })),
    });
    await transferPage.locator('#cloud-transfer-note.is-error').filter({ hasText: '正在处理其他操作' }).waitFor();
    assert.equal(imports, 0);
    assert.ok(await transferPage.locator('#compshare-save-btn').isEnabled());
  } finally {
    releaseSave();
  }
  await radar.locator('#github-radar-note').filter({ hasText: '已写入' }).waitFor();
  assert.equal(await address.inputValue(), 'https://radar.example.test');
  assert.equal(await ip.inputValue(), '192.0.2.1');
  assert.equal(await password.inputValue(), '');
  await transferPage.unroute('**/api/tools/github-radar-config');
  await transferPage.unroute('**/api/tools/github-radar-config/import');
  await transferPage.locator('[data-el-action="proxy-toggle"]').click();
  const proxyPicker = transferPage.locator('button[data-el-proxy-pick]');
  const fileChooser = transferPage.waitForEvent('filechooser');
  await proxyPicker.press('Enter');
  await (await fileChooser).setFiles({
    name: 'nodes.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(['first', 'second'].map(tag => ({
      tag, type: 'hysteria2', server: 'proxy.example.test', server_port: 443, password: 'fake', tls: { enabled: true },
    })))),
  });
  const nodePicker = transferPage.locator('#elevenlabs-account-list .theme-select');
  await nodePicker.click();
  await transferPage.getByRole('option', { name: /second/ }).click();
  const proxyRoute = '**/api/elevenlabs/accounts/sample/proxy';
  await transferPage.route(proxyRoute, route => route.fulfill({ json: fixture }));
  const proxySave = transferPage.waitForRequest(proxyRoute);
  await transferPage.locator('[data-el-action="proxy-save-node"]').click();
  assert.equal((await proxySave).postDataJSON().label, 'second');
  await transferPage.locator('#elevenlabs-note').filter({ hasText: '已通过' }).waitFor();
  await transferPage.locator('[data-el-action="proxy-toggle"]').click();
  assert.deepEqual(startupErrors, []);
  assert.equal(await transferPage.locator('.gsc-provider select').count(), 0);
  await transferPage.locator('#gsc-file').setInputFiles({
    name: 'client.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ installed: { client_id: 'test.apps.googleusercontent.com', client_secret: 'fake' } })),
  });
  await transferPage.waitForSelector('#gsc-open[href^="https://accounts.google.com/"]', { state: 'attached' });
  await transferPage.locator('#gsc-cancel').dispatchEvent('click');
  await transferPage.locator('#gsc-status').filter({ hasText: '未授权' }).waitFor({ state: 'attached' });
  const sites = ['sc-domain:example.org', 'https://www.example.org/'];
  await fs.mkdir(path.join(directory, 'credentials'), { recursive: true });
  await fs.writeFile(path.join(directory, 'credentials', 'search-console.json'), JSON.stringify({
    client: { client_id: 'test.apps.googleusercontent.com', client_secret: 'fake' }, refreshToken: 'fake', sites,
  }));
  await transferPage.reload();
  await transferPage.locator('#gsc-status').filter({ hasText: '已授权' }).waitFor({ state: 'attached' });
  const details = transferPage.locator('#gsc-sites');
  assert.equal(await details.evaluate(el => el.open), false);
  await transferPage.locator('#runtime-open').click();
  await transferPage.locator('[data-settings-tab=tools]').click();
  await transferPage.locator('#video-tools-toggle').uncheck();
  await transferPage.locator('[data-settings-tab=cloud]').click();
  assert.ok(await transferPage.locator('.gsc-provider').isHidden());
  await transferPage.locator('[data-settings-tab=tools]').click();
  const refreshed = transferPage.waitForResponse('**/api/search-console');
  await transferPage.locator('#video-tools-toggle').check();
  assert.ok((await refreshed).ok());
  await transferPage.locator('[data-settings-tab=cloud]').click();
  await transferPage.locator('.gsc-provider').waitFor();
  assert.equal(await details.locator('summary span').textContent(), '可用站点（2）');
  await details.locator('summary').click();
  assert.equal(await details.evaluate(el => el.open), true);
  assert.deepEqual(await details.locator('li').allTextContents(), sites);
  const alignment = await transferPage.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const center = selector => rect(selector).top + rect(selector).height / 2;
    return {
      indent: rect('#gsc-sites li').left - rect('#gsc-sites summary span').left,
      status: center('#gsc-status') - center('#gsc-import'),
      neighbor: center('#featurize-status') - center('#featurize-refresh'),
    };
  });
  for (const [name, delta] of Object.entries(alignment)) assert.ok(Math.abs(delta) < 1, name + ' offset: ' + delta);
  await transferPage.locator('#gsc-clear').click();
  await transferPage.locator('#runtime-close').click();
  await transferPage.locator('#gsc-sites.hidden').waitFor({ state: 'attached' });
  assert.deepEqual(startupErrors, []);
  for (const selector of ['[data-el-action="export-mcp"]', '#cloud-export']) {
    const download = transferPage.waitForEvent('download');
    await transferPage.locator(selector).dispatchEvent('click');
    const filename = await (await download).path();
    const data = JSON.parse(await fs.readFile(filename, 'utf8'));
    if (selector === '#cloud-export') {
      assert.deepEqual(data.providers, { elevenlabs: exported });
      const posted = transferPage.waitForRequest('**/api/tools/elevenlabs-config/import');
      await transferPage.locator('#cloud-file').setInputFiles(filename);
      assert.deepEqual(JSON.parse((await posted).postDataJSON().text), exported);
      await transferPage.locator('#cloud-transfer-note').filter({ hasText: '已导入' }).waitFor({ state: 'attached' });
    } else {
      assert.equal(data.accounts[0].api_key, undefined);
      assert.equal(data.accounts[0].oauth.refresh_token, 'sample-token');
    }
  }
  // OAuth polling: a late reply for a cancelled job leaves the next job alone, and a lost job ends the wait.
  let started = 0, releaseFirst;
  const firstHeld = new Promise(resolve => { releaseFirst = resolve; });
  await transferPage.route('**/api/elevenlabs/oauth/start', route => route.fulfill({ json: { jobId: `job${++started}`, authUrl: `https://auth.example.test/${started}` } }));
  await transferPage.route('**/api/elevenlabs/oauth/jobs/*/cancel', route => route.fulfill({ json: {} }));
  let lost = false;
  await transferPage.route(/oauth\/jobs\/job\d$/, async route => {
    if (route.request().url().endsWith('job1')) { await firstHeld; return route.fulfill({ json: { status: 'failed', error: '旧任务结果' } }); }
    return lost ? route.fulfill({ status: 404, json: { error: 'OAuth 授权任务不存在' } }) : route.fulfill({ json: { status: 'pending' } });
  });
  const oauthBox = transferPage.locator('#elevenlabs-oauth-box:not(.hidden)');
  const authorize = () => transferPage.locator('[data-el-action="oauth"]').first().dispatchEvent('click');
  const firstPoll = transferPage.waitForRequest(/jobs\/job1$/);
  await authorize();
  await firstPoll;
  await transferPage.locator('#elevenlabs-oauth-cancel').dispatchEvent('click');
  await authorize();
  await oauthBox.waitFor({ state: 'attached' });
  const lateReply = transferPage.waitForResponse(/jobs\/job1$/);
  releaseFirst();
  await (await lateReply).finished();
  await transferPage.waitForResponse(/jobs\/job2$/);
  assert.equal(await oauthBox.count(), 1);
  assert.equal(await transferPage.locator('#elevenlabs-oauth-url').inputValue(), 'https://auth.example.test/2');
  lost = true;
  await transferPage.getByText('授权任务已失效，请重新发起授权').waitFor({ state: 'attached' });
  assert.equal(await oauthBox.count(), 0);
  // A provider import and a different provider's setup can fail independently.
  await transferPage.route('**/cloud-tools/elevenlabs-settings.js', route => route.abort());
  await transferPage.route('**/cloud-tools/featurize-settings.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: 'export function mount({ section }) { section.innerHTML = "<button>partial</button>"; throw Error("fixture"); }',
  }));
  await transferPage.reload();
  await transferPage.locator('#messages .message.user').filter({ hasText: '组件开关前的历史' }).waitFor();
  assert.equal(await transferPage.locator('#elevenlabs-config-section, #featurize-config-section').count(), 0);
  assert.equal(await transferPage.locator('#compshare-save-btn, #gsc-status').count(), 2);
  const save = transferPage.waitForResponse(res => res.url().endsWith('/api/tools/compshare-config') && res.request().method() === 'PUT');
  await transferPage.locator('#compshare-public-key').evaluate(input => input.value = 'id');
  await transferPage.locator('#compshare-private-key').evaluate(input => input.value = 'secret');
  await transferPage.locator('#compshare-save-btn').dispatchEvent('click');
  const saveResponse = await save;
  assert.deepEqual(saveResponse.request().postDataJSON(), { publicKey: 'id', privateKey: 'secret' });
  assert.deepEqual(await saveResponse.json(), { configured: false });
  await assert.rejects(fs.access(cloudEnv.COMPSHARE_CONFIG_FILE), { code: 'ENOENT' });
  assert.deepEqual(startupErrors, []);
  await transferPage.close();
  await mountPage.addInitScript(() => localStorage.setItem('fox:ui:video-tools', '1'));
  const other = await request(`${profile}/sessions`, 'POST', {});
  await request(`${profile}/work-state`, 'PATCH', { sessionId: other.sessionId, value: { mounts: { channel } } });
  await request(`${profile}/select-session`, 'POST', { sessionId, connect: false });
  await mountPage.route('**/api/channels/status', route => route.fulfill({ json: { channels: [{ ...channel, id: channel.channelId }] } }));
  let catalog = [{ id: 'list_a', title: '常规' }, { id: 'list_b', title: '播客', is_podcast: true }];
  let failCatalog = false;
  await mountPage.route('**/api/channels/test-channel/playlists', route =>
    failCatalog ? route.fulfill({ status: 503, json: { error: 'offline' } }) : route.fulfill({ json: { playlists: catalog } }));
  await mountPage.goto(base);
  await mountPage.locator('#session-tools-btn').click();
  const gscTool = mountPage.locator('[data-toggle-tool="builtin:search-console"]');
  assert.equal(await gscTool.isChecked(), false);
  const savedGsc = mountPage.waitForResponse(response => response.url().endsWith('/work-state')
    && response.request().method() === 'PATCH' && response.request().postData().includes('builtin:search-console'));
  await gscTool.check();
  assert.ok((await (await savedGsc).json()).workState.mounts.selectedTools.includes('builtin:search-console'));
  await mountPage.locator('#session-tools-manage').click();
  await mountPage.locator('[data-settings-pane=tools] #global-tools-section').waitFor();
  assert.equal(await mountPage.locator('[data-settings-tab=tools]').getAttribute('aria-selected'), 'true');
  await mountPage.locator('#runtime-close').click();
  const playlistButton = mountPage.locator('#session-playlist-btn');
  const menu = mountPage.locator('#session-channel-menu');
  const listA = menu.locator('[data-pick-playlist="list_a"]');
  const listB = menu.locator('[data-pick-playlist="list_b"]');
  await playlistButton.click();
  await listA.waitFor();
  // Wherever the button sits, the menu stays inside the conversation pane and its switches stay visible.
  const original = mountPage.viewportSize();
  const measureMenu = () => mountPage.evaluate(() => {
    const menu = document.querySelector('#session-channel-menu').getBoundingClientRect(), pane = document.querySelector('.chat-body').getBoundingClientRect();
    return { right: pane.right - menu.right, left: menu.left - pane.left, toggle: menu.right - document.querySelector('.session-playlist-row input').getBoundingClientRect().right,
      shift: parseFloat(document.querySelector('#session-channel-menu').style.getPropertyValue('--menu-shift')) || 0 };
  });
  await mountPage.locator('.session-playlist-title').first().evaluate(node => { node.dataset.name = node.textContent; node.textContent = '很长的播放列表名称'.repeat(8); });
  const spills = [];
  for (const width of [1280, 900, 760, 700, 640]) {
    await mountPage.setViewportSize({ width, height: 800 });
    await mountPage.waitForTimeout(150);
    spills.push({ width, ...await measureMenu() });
  }
  assert.ok(spills.every(spill => spill.right >= 7 && spill.left >= 7 && spill.toggle >= 0), JSON.stringify(spills));
  assert.ok(spills.some(spill => spill.shift < 0), `some width must need the shift: ${JSON.stringify(spills)}`);
  if (process.env.FOX_SCREENSHOT_DIR) await mountPage.screenshot({ path: path.join(process.env.FOX_SCREENSHOT_DIR, 'playlist-menu.png') });
  await mountPage.locator('.session-playlist-title').first().evaluate(node => { node.textContent = node.dataset.name; });
  await mountPage.setViewportSize(original);
  for (const list of [listA, listB]) {
    const pending = mountPage.waitForResponse(response => response.url().endsWith('/work-state')
      && response.request().method() === 'PATCH' && response.request().postDataJSON()?.value?.mounts);
    await list.check();
    const response = await pending;
    assert.ok(response.ok());
    savedChannel = (await response.json()).workState.mounts.contexts['channel-bridge'];
  }
  assert.deepEqual(savedChannel.playlists, catalog.map(({ id, title }) => ({ id, title })));
  await mountPage.locator(`[data-tab-session="${other.sessionId}"]`).click();
  await menu.waitFor({ state: 'hidden' });
  await mountPage.locator(`[data-tab-session="${sessionId}"]`).click();
  await mountPage.reload();
  failCatalog = true;
  await playlistButton.click();
  await menu.getByText('读取失败，请重新打开').waitFor();
  assert.ok(await listA.isChecked());
  assert.ok(await listB.isChecked());
  failCatalog = false;
  catalog = [catalog[0]];
  await playlistButton.click();
  await playlistButton.click();
  await menu.getByText('未列出').waitFor();
  const removed = mountPage.waitForResponse(response => response.url().endsWith('/work-state')
    && response.request().method() === 'PATCH' && response.request().postDataJSON()?.value?.mounts);
  await listB.uncheck();
  savedChannel = (await (await removed).json()).workState.mounts.contexts['channel-bridge'];
  assert.deepEqual(savedChannel.playlists, catalog);
  assert.equal(await listB.isEnabled(), false);
  catalog = [...catalog, { id: 'list_b', title: '播客', is_podcast: true }];
  await playlistButton.click();
  await playlistButton.click();
  let releaseWrite, sawWrite;
  const writeGate = new Promise(resolve => { releaseWrite = resolve; });
  const writeStarted = new Promise(resolve => { sawWrite = resolve; });
  let mountsSaved = false;
  await mountPage.route('**/work-state', async route => {
    if (route.request().method() !== 'PATCH' || !route.request().postDataJSON()?.value?.mounts) return route.continue();
    sawWrite();
    await writeGate;
    const response = await route.fetch();
    mountsSaved = response.ok();
    await route.fulfill({ response });
  });
  let savedBeforePrompt;
  await mountPage.route('**/prompt', route => {
    savedBeforePrompt = mountsSaved;
    return route.continue();
  });
  const response = mountPage.waitForResponse(value => value.url().endsWith('/prompt'));
  try {
    await listB.check();
    await writeStarted;
    const input = mountPage.locator('#prompt-input');
    await input.fill('挂载保存后发送');
    await input.press('Enter');
    await mountPage.locator('#messages .message.user').getByText('挂载保存后发送', { exact: true }).waitFor();
  } finally {
    releaseWrite();
  }
  assert.ok((await response).ok());
  assert.equal(savedBeforePrompt, true);
  savedChannel = { ...savedChannel, playlists: catalog.map(({ id, title }) => ({ id, title })) };
  console.log('PASS: multiple playlist defaults survive reload, stay session-scoped, and save before sending');
  await mountPage.close();
  await stop();

  await start(componentIds);
  assert.deepEqual(await request('/api/components'), Object.fromEntries(componentIds.map(id => [id, false])));
  for (const [route, method] of [
    ['/api/search-console', 'GET'], ['/api/channels/status', 'GET'], ['/api/fish-audio/test', 'POST'], ['/api/elevenlabs/accounts', 'GET'], ['/api/codex-prices', 'GET'], [`${profile}/live?sessionId=${sessionId}`, 'GET'], [`${profile}/usage`, 'POST'],
  ]) {
    assert.equal((await fetch(base + route, { method })).status, 404);
  }

  const page = await browser.newPage(), pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(base);
  await page.locator('#messages').getByText('组件开关前的历史', { exact: true }).first().waitFor();
  assert.equal(await page.locator('#flow-toggle, #storybook-toggle, #channels-open, #cloud-providers-section, #credit-usage, .profile-refresh').count(), 0);
  assert.equal(await page.locator('[data-settings-tab=cloud]:not(.hidden)').count(), 0);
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
    const png = document.createElement('canvas').toDataURL().split(',')[1];
    transfer.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'core-note.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  const wake = page.waitForResponse(response => response.url().endsWith('/queue') && response.request().postDataJSON()?.action === 'wake');
  await input.press('Enter');
  await wake;
  await page.locator('#messages .message.user').filter({ hasText: '组件关闭后走队列发送' }).locator('.prompt-file[data-kind="image"][title="core-note.png"]').waitFor();
  const saved = await request(`${profile}/work-state`, 'PATCH', { sessionId, value: { mounts: { selectedTools: [] } } });
  assert.deepEqual(saved.workState.mounts.contexts['channel-bridge'], savedChannel);
  await page.goto('about:blank');
  await stop();

  await start();
  assert.ok(!(await request('/api/tools')).defaultTools.includes(imageId));
  await page.goto(base);
  await page.locator('#messages .message.user').filter({ hasText: '组件关闭后走队列发送' }).waitFor();
  const toolbar = page.locator('#storybook-toggle, #flow-toggle, #fox-live-toggle');
  assert.equal(await toolbar.count(), 0);
  assert.equal((await fetch(base + `${profile}/live?sessionId=${sessionId}`)).status, 404);
  for (const [id, selector] of [['storybook', '#storybook-toggle'], ['fox-live', '#fox-live-toggle'], ['flow', '#flow-toggle']]) {
    await page.locator('#runtime-open').click();
    await page.locator('[data-settings-tab=tools]').click();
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
  await page.route('**/components/session-panels/session-panels.js', route => route.abort());
  await page.goto(base);
  await page.locator('#messages .message.user').filter({ hasText: '组件关闭后走队列发送' }).waitFor();
  assert.equal(await page.locator('#flow-toggle').count(), 0, 'failed module import leaves the core view available');
  assert.equal(await page.locator('#credit-usage').count(), 1, 'a failed component does not affect other components');
  await page.unroute('**/components/session-panels/session-panels.js');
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
