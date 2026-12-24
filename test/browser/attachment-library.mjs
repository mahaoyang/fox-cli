import assert from 'node:assert/strict';
import { readPublicAsset } from './fixture-files.mjs';
import { attachmentToken } from '../../shared/contracts/attachment.js';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage(), errors = [], deleted = [];
  const file = (name, references) => ({ name, path: '/data/attachments/library/' + name, token: attachmentToken('/data/attachments/library/' + name, name), size: 1024, createdAt: '2026-11-11', sourceSessionId: 'original', references });
  let delayedPreview;
  let files = [file('used.txt', [{ sessionId: 'new', title: '续接会话' }]), file('unused.txt', [])];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://fox.test/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><link rel="stylesheet" href="/ui/index.css"><button id="attachment-library-open">管理附件</button><div id="toast"></div>' });
    if (url.pathname === '/api/attachments') {
      const lightweight = url.searchParams.get('references') === '0';
      return route.fulfill({ json: { files: lightweight ? files.map(({ references, ...rest }) => rest) : files } });
    }
    if (url.pathname.endsWith('.css')) return route.fulfill({ contentType: 'text/css', body: await readPublicAsset(url.pathname) });
    if (url.pathname === '/api/attachments/preview') {
      if (delayedPreview && url.searchParams.get('path') === files[0].path) await delayedPreview;
      return route.fulfill({ json: { kind: 'text', text: url.searchParams.get('path') === files[0].path ? 'kept original content' : 'second preview' } });
    }
    if (url.pathname === '/api/attachments/delete') {
      const body = route.request().postDataJSON(); assert.equal(body.confirmed, true); deleted.push(...body.paths);
      files = files.filter(file => !body.paths.includes(file.path));
      return route.fulfill({ json: { cleaned: body.paths.length, errors: [] } });
    }
    await route.fulfill({ contentType: 'text/javascript', body: await readPublicAsset(url.pathname) });
  });
  await page.goto('http://fox.test/');
  const startup = page.waitForResponse('**/api/attachments?references=0');
  await page.evaluate(async () => { (await import('/features/composer/attachment-library.js')).initAttachmentLibrary({ sessionId: () => 'new' }); });
  await startup;
  await page.locator('#attachment-library-open').evaluate(button => { button.click(); button.click(); });
  await page.locator('[data-pick]').first().waitFor();
  assert.equal(await page.locator('[data-pick]').count(), 2);
  await page.locator('[data-preview-file]').first().click();
  await page.getByText('kept original content', { exact: true }).waitFor();
  let resume;
  delayedPreview = new Promise(resolve => { resume = resolve; });
  const slow = page.waitForRequest('**/api/attachments/preview?*');
  await page.locator('[data-preview-file]').first().click();
  await slow;
  await page.locator('[data-preview-file]').last().click();
  await page.getByText('second preview', { exact: true }).waitFor();
  resume();
  const focus = page.waitForResponse('**/api/attachments?references=0');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await focus;
  assert.equal(await page.locator('[data-preview]').textContent(), 'second preview');
  await page.locator('[data-unused]').check();
  assert.equal(await page.locator('[data-pick]').count(), 1);
  await page.locator('[data-all]').click(); await page.locator('[data-delete]').click();
  assert.equal(deleted.length, 0, 'selection alone cannot delete files');
  await page.locator('.app-confirm').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.modal[aria-label="附件管理"]').count(), 1, 'cancel leaves manager open');
  assert.equal(deleted.length, 0);
  await page.locator('[data-delete]').click();
  await page.locator('.app-confirm:not(.hidden) [data-confirm]').click();
  await page.getByText('没有匹配的附件', { exact: true }).waitFor();
  assert.deepEqual(deleted, ['/data/attachments/library/unused.txt']);
  await page.locator('[data-unused]').uncheck(); assert.equal(await page.locator('[data-pick]').count(), 1);
  await page.locator('[data-search]').fill('not-found'); assert.equal(await page.locator('[data-pick]').count(), 0);
  await page.locator('[data-search]').fill('');
  await page.locator('[data-all]').click();
  await page.locator('[data-delete]').click();
  await page.locator('.app-confirm:not(.hidden)').waitFor();
  const exit = await page.evaluate(() => {
    const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    escape();
    escape();
    const manager = document.querySelector('[aria-label="附件管理"]');
    return { inert: manager.inert, leaving: manager.getAnimations().some(a => a.transitionProperty === 'display') };
  });
  assert.deepEqual(exit, { inert: true, leaving: true });
  await page.waitForFunction(() => !document.querySelector('.modal'));
  assert.deepEqual(errors, []);
  console.log('PASS attachment manager: references, preview, search, unused filter, selection, explicit confirmation and cancellation');
} finally { await browser.close(); }
