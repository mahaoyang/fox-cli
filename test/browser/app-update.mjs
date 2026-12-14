import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.FOX_CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  let mode = 'new';
  await page.route('http://fox.test/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') {
      const html = await fs.readFile(new URL('../../public/index.html', import.meta.url), 'utf8');
      return route.fulfill({ contentType: 'text/html', body: html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '') });
    }
    if (pathname === '/api/app-update') return route.fulfill({ json: { current: '0.2.0' } });
    if (pathname === '/api/app-update/check') return route.fulfill({ status: mode === 'error' ? 502 : 200, json: mode === 'error' ? { error: '检查更新失败' } : { current: '0.2.0', latest: '0.3.0', available: mode === 'new', published: true, url: 'https://github.com/mahaoyang/fox-cli/releases/tag/v0.3.0' } });
    try { await route.fulfill({ contentType: pathname.endsWith('.svg') ? 'image/svg+xml' : pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: await readPublicAsset(pathname) }); }
    catch { await route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async () => { const { initAppUpdate } = await import('/modules/app-update.js'); initAppUpdate(); document.querySelector('#runtime-modal').classList.remove('hidden'); });
  assert.equal(await page.locator('[data-settings-pane=general] #app-update').count(), 1);
  await page.waitForFunction(() => document.querySelector('#app-version').textContent === 'v0.2.0');
  assert.equal(await page.locator('#app-update-note').textContent(), '');
  await page.locator('#app-update-check').click();
  await page.waitForFunction(() => document.querySelector('#app-update-note').textContent.includes('发现新版本'));
  assert.equal(await page.locator('#app-update-install').innerText(), '前往发布页');
  mode = 'same'; await page.locator('#app-update-check').click();
  await page.waitForFunction(() => document.querySelector('#app-update-note').textContent.includes('已是最新版本'));
  assert(await page.locator('#app-update-install').isHidden());
  mode = 'error'; await page.locator('#app-update-check').click();
  await page.waitForFunction(() => document.querySelector('#app-update-note').textContent.includes('失败'));
  assert(await page.locator('#app-update-check').isEnabled());
  assert.equal(await page.locator('#app-update-auto').isVisible(), false);
  assert(await page.locator('#app-sync-time').isHidden());
  await page.reload();
  await page.mouse.move(0, 0);
  await page.addStyleTag({ content: "* { transition: none !important }" });
  await page.evaluate(async () => {
    const state = { current: '1.0.2', installable: true, autoUpdate: true };
    window.installCalls = 0;
    window.foxDesktop = { platform: 'win32', update: {
      syncTime: async () => { window.clockCalls = (window.clockCalls || 0) + 1; return '已校时'; },
      info: async () => state,
      check: async () => ({ latest: '1.0.3', available: true, published: true, installer: {} }),
      setAuto: async autoUpdate => Object.assign(state, { autoUpdate }),
      install: async () => { window.installCalls++; },
      onStatus: callback => { window.deliverUpdateStatus = status => callback(Object.assign(state, status)); },
    } };
    const { initAppUpdate } = await import('/modules/app-update.js');
    initAppUpdate();
    document.querySelector('#runtime-modal').classList.remove('hidden');
  });
  const auto = page.getByRole('switch', { name: '自动更新' });
  await auto.waitFor();
  const clock = page.getByRole('button', { name: '校准时间' });
  await clock.waitFor();
  const style = node => {
    const { height, borderRadius, borderWidth, backgroundColor } = getComputedStyle(node);
    return { height, borderRadius, borderWidth, backgroundColor };
  };
  assert.deepEqual(await clock.evaluate(style), { height: '24px', borderRadius: '6px', borderWidth: '0px', backgroundColor: 'rgba(0, 0, 0, 0)' });
  const bounds = await clock.evaluate(node => ({ width: node.offsetWidth, height: node.offsetHeight }));
  assert.equal(bounds.width, bounds.height);
  await clock.click();
  assert.equal(await page.evaluate(() => window.clockCalls), 1);
  assert(await clock.isEnabled());
  assert.equal(await auto.isChecked(), true);
  await page.evaluate(() => window.deliverUpdateStatus({ installable: true, autoUpdate: true, pendingVersion: '1.0.3' }));
  assert.match(await page.locator('#app-update-auto-note').innerText(), /新版本已就绪/);
  assert(await page.locator('#app-update-check').isHidden());
  assert.equal(await page.locator('#app-update-install').innerText(), '升级');
  await auto.uncheck();
  assert.equal(await auto.isChecked(), false);
  await page.waitForFunction(() => document.querySelector('#app-update-auto-note').textContent === '新版本已下载');
  await page.evaluate(() => window.deliverUpdateStatus({ pendingVersion: null }));
  assert(await page.locator('#app-update-install').isHidden());
  assert.equal(await page.locator('#app-update-auto-note').textContent(), '');
  await page.locator('#app-update-check').click();
  await page.locator('#app-update-install').waitFor();
  assert(await page.locator('#app-update-check').isHidden());
  const upgrade = page.locator('#app-update-install');
  const confirmation = page.getByRole('dialog', { name: '升级到最新版本' });
  await upgrade.click();
  await confirmation.getByRole('button', { name: '取消' }).click();
  assert.equal(await page.evaluate(() => window.installCalls), 0);
  await upgrade.click();
  await confirmation.getByRole('button', { name: '升级' }).click();
  await page.waitForFunction(() => window.installCalls === 1);
  console.log('app-update browser: passed');
} finally { await browser.close(); }
