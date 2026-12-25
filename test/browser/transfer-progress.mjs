import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

const { browser, base, close } = await startFox();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  let release;
  await page.route('**/api/profile-transfer?format=zip', async route => {
    await new Promise(resolve => { release = resolve; });
    await route.fulfill({ status: 500, json: { error: 'fixture stop' } });
  });
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#profiles-export').onclick);
  // The section's tab is irrelevant here, so show the bar on its own to measure it.
  await page.evaluate(() => document.body.append(document.querySelector('#profiles-transfer-progress')));
  const track = page.locator('#profiles-transfer-progress');
  const share = () => track.evaluate(el => parseFloat(getComputedStyle(el.firstElementChild).width) / el.clientWidth);
  for (const round of ['first', 'second']) {
    await page.evaluate(() => document.querySelector('#profiles-export').click());
    await page.waitForFunction(() => document.querySelector('#profiles-transfer-progress').matches('.is-indeterminate:not(.hidden)'));
    await page.waitForTimeout(200); // Past the 120ms width transition.
    assert.ok(Math.abs(await share() - .36) < .02, `${round} transfer shows the waiting bar`);
    release();
    await page.waitForFunction(() => document.querySelector('#profiles-transfer-progress').matches('.hidden:not(.is-indeterminate)'));
  }
  assert.deepEqual(errors, []);
  console.log('Transfer progress: the waiting bar shows again on every later transfer PASS');
} finally { await close(); }
