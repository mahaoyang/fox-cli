import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.FOX_PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ headless: true, ...(process.env.FOX_CHROMIUM_PATH ? { executablePath: process.env.FOX_CHROMIUM_PATH } : {}), args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('http://fox.test/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    const type = pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.js') ? 'text/javascript' : pathname.endsWith('.svg') ? 'image/svg+xml' : 'text/html';
    await route.fulfill({ contentType: type, body: await readPublicAsset(pathname) });
  });
  await page.addInitScript(() => {
    const start = document.startViewTransition.bind(document);
    window.themeTransitions = [];
    document.startViewTransition = update => {
      const transition = start(update);
      const record = { finished: transition.finished };
      window.themeTransitions.push(record);
      void transition.ready.then(() => {
        record.duration = getComputedStyle(document.documentElement, '::view-transition-group(root)').animationDuration;
      }, () => {});
      return transition;
    };
  });
  await page.goto('http://fox.test/ui/showcase.html');
  await page.waitForSelector('.theme-select');
  const colors = {};
  for (const tone of ['light', 'dark']) {
    await page.evaluate(tone => { document.documentElement.dataset.tone = tone; }, tone);
    colors[tone] = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      return { page: getComputedStyle(document.body).backgroundColor, text: root.getPropertyValue('--text').trim(), hover: root.getPropertyValue('--hover-bg').trim() };
    });
    assert.ok(colors[tone].text && colors[tone].hover);
    const input = page.locator('.showcase-fields input:not([type])');
    const select = page.locator('.theme-select');
    assert.equal(await select.evaluate(el => getComputedStyle(el).minHeight), '36px');
    assert.equal(await input.evaluate(el => getComputedStyle(el).minHeight), '36px');
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--control-size-lg', '44px');
      document.documentElement.style.setProperty('--font-size-12', '15px');
      document.documentElement.style.setProperty('--space-8', '14px');
    });
    assert.equal(await select.evaluate(el => getComputedStyle(el).minHeight), '44px');
    assert.equal(await input.evaluate(el => getComputedStyle(el).minHeight), '44px');
    assert.equal(await select.evaluate(el => getComputedStyle(el).fontSize), '15px');
    assert.equal(await page.locator('.prompt-file').evaluate(el => getComputedStyle(el).fontSize), await page.locator('.prompt-file').evaluate(el => getComputedStyle(el.parentElement).fontSize));
    assert.equal(await page.locator('.ui-cluster').first().evaluate(el => getComputedStyle(el).gap), '14px');
    await page.evaluate(() => document.documentElement.removeAttribute('style'));
    await select.click();
    await page.locator('.theme-select-option').last().click();
    assert.equal(await page.locator('#showcase-select').inputValue(), 'Kiro 模型');
    await page.locator('#theme-toggle').focus();
    const before = await page.locator('#theme-toggle').getAttribute('aria-pressed');
    await page.keyboard.press('Enter');
    await page.waitForFunction(before => document.querySelector('#theme-toggle').getAttribute('aria-pressed') !== before, before);
    await page.evaluate(() => themeTransitions.at(-1).finished);
    assert.equal(await page.evaluate(() => themeTransitions.at(-1).duration), '0.24s');
    assert.ok(await page.locator('#theme-toggle').evaluate(button => document.activeElement === button));
  }
  assert.notEqual(colors.light.page, colors.dark.page);
  await page.evaluate(() => {
    const button = document.querySelector('#theme-toggle');
    button.click(); button.click(); button.click();
  });
  await page.waitForFunction(() => document.documentElement.dataset.tone === localStorage.getItem('fox:ui:tone'));
  await page.evaluate(() => themeTransitions.at(-1).finished);
  const saved = await page.locator('html').getAttribute('data-tone');
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('data-tone'), saved);
  assert.equal(await page.evaluate(() => themeTransitions.length), 0, 'the saved tone bootstraps without animating');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#theme-toggle').click();
  assert.notEqual(await page.locator('html').getAttribute('data-tone'), saved);
  assert.equal(await page.evaluate(() => themeTransitions.length), 0, 'reduced motion bypasses snapshots');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.startViewTransition = undefined; });
  await page.locator('#theme-toggle').click();
  assert.equal(await page.locator('html').getAttribute('data-tone'), saved, 'fallback still applies the requested tone');
  for (const width of [390, 800, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `showcase does not overflow at ${width}px`);
  }
  assert.deepEqual(failures, []);
  console.log('UI themes, size propagation, shared layout and native control interaction PASS');
} finally { await browser.close(); }
