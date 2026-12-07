import assert from 'node:assert/strict';
import { readPublicAsset } from './fixture-files.mjs';

const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  const errors = [];
  const uploads = [];
  const cleanupRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  let oldFilter, firstUpload;
  const heldFilter = new Promise(resolve => { oldFilter = resolve; });
  const heldUpload = new Promise(resolve => { firstUpload = resolve; });
  const asset = id => ({ id, name: id, category: 'other', scope: 'shared', exists: true });
  await page.route('http://fox.test/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      const html = (await readPublicAsset('/index.html')).toString().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
      return route.fulfill({ contentType: 'text/html', body: html });
    }
    if (url.pathname === '/api/channels/assets') {
      const category = url.searchParams.get('category');
      if (category === 'character') await heldFilter;
      return route.fulfill({ json: { assets: [asset(category === 'character' ? 'outdated' : 'visible')] } });
    }
    if (url.pathname === '/api/channels/assets/upload') {
      const filename = decodeURIComponent(route.request().headers()['x-file-name']);
      uploads.push(filename);
      if (filename === 'first.png') {
        await heldUpload;
        return route.fulfill({ status: 400, json: { error: '故意失败' } });
      }
      return route.fulfill({ json: { asset: asset(filename) } });
    }
    if (url.pathname === '/api/channels/assets/audit') {
      return route.fulfill({ json: { orphans: [{ name: '旧素材', channel_id: 'old' }], missing: [], unassigned: [], unreferenced: ['/managed/orphan'] } });
    }
    if (url.pathname === '/api/channels/assets/cleanup') {
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: { files: [{ path: '/managed/orphan' }], confirmation: 'a'.repeat(64) } });
      }
      cleanupRequests.push(route.request().postDataJSON());
      return route.fulfill({ json: { removed: ['/managed/orphan'], warnings: [] } });
    }
    try {
      return await route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript',
        body: await readPublicAsset(url.pathname) });
    } catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async () => {
    const { setupChannels } = await import('/modules/channels.js');
    window.messages = [];
    setupChannels({ $: selector => document.querySelector(selector), toast: value => window.messages.push(String(value)) });
    document.querySelector('#channels-modal').classList.remove('hidden');
    document.querySelector('[data-tab=assets]').click();
  });
  const category = page.locator('#asset-filter-category');
  await category.selectOption('character');
  const late = page.waitForResponse(response => response.url().includes('category=character'));
  await category.selectOption('bgm');
  const assets = page.locator('#channel-assets-list');
  await assets.getByText('visible', { exact: true }).waitFor();
  oldFilter();
  await late;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await assets.getByText('outdated').count(), 0);

  await page.locator('#asset-open-add-btn').click();
  const input = page.locator('#asset-file-input');
  const file = name => ({ name, mimeType: 'image/png', buffer: Buffer.from(name) });
  const firstRequest = page.waitForRequest(request => request.headers()['x-file-name'] === 'first.png');
  await input.setInputFiles([file('first.png'), file('second.png')]);
  await firstRequest;
  await input.setInputFiles(file('third.png'));
  assert.deepEqual(uploads, ['first.png']);
  await page.locator('#asset-add-close').click();
  await page.locator('#asset-open-add-btn').click();
  await page.locator('#asset-input-notes').fill('新窗口备注');
  firstUpload();
  await page.waitForFunction(() => window.messages.length === 2);
  assert.deepEqual(uploads, ['first.png', 'second.png', 'third.png']);
  assert.equal(await page.locator('#asset-input-notes').inputValue(), '新窗口备注');
  assert.match((await page.evaluate(() => window.messages))[0], /已导入 1\/2/);
  await page.locator('#asset-add-close').click();
  await page.locator('#asset-maintenance summary').click();
  await page.locator('#asset-audit').click();
  await page.locator('#asset-audit-results').getByText('孤儿：旧素材（old）').waitFor();
  assert.equal(await page.locator('#asset-transfer-source').inputValue(), 'old');
  await page.locator('#asset-cleanup').click();
  const dialog = page.getByRole('dialog', { name: '清理无引用托管副本' });
  await dialog.getByText('/managed/orphan').waitFor();
  await dialog.getByRole('button', { name: '取消' }).click();
  assert.deepEqual(cleanupRequests, []);
  await page.locator('#asset-cleanup').click();
  await dialog.getByRole('button', { name: '永久清理' }).click();
  await page.waitForFunction(() => window.messages.some(message => message.includes('已清理 1')));
  assert.deepEqual(cleanupRequests, [{ confirmation: 'a'.repeat(64) }]);
  assert.deepEqual(errors, []);
  console.log('PASS browser: asset filter, ordered import batches, audit and cleanup confirmation');
} finally { await browser.close(); }
