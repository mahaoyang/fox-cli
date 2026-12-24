import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

const { base, api, browser, close } = await startFox();
try {
  await api('instances', { name: 'Chat', provider: 'codex', simulation: true });
  const { instance } = await api('instances', { name: 'CCL', provider: 'claude', simulation: true });
  const page = await browser.newPage({ colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.addInitScript(({ id, now }) => {
    localStorage.setItem('fox-profile-usage', JSON.stringify({ [id]: { fetchedAt: now, rateLimits: {
      primary: { windowDurationMins: 300, usedPercent: 100, resetsAt: now / 1000 + 8070 },
      secondary: { windowDurationMins: 10080, usedPercent: 26, resetsAt: now / 1000 + 184200 },
    } } }));
  }, { id: instance.id, now });
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#session-tab-new').onclick);
  await page.locator('#account-open').click();
  await page.locator(`.profile-select[data-id="${instance.id}"]`).click();
  const stats = page.locator('#account-stats');
  const countdowns = stats.locator('.account-countdown');
  assert.deepEqual(await stats.locator('.account-stat .account-stat-value').allTextContents(), ['0%', '74%']);
  assert.deepEqual(await countdowns.allTextContents(), ['2小时14分后重置', '2天3小时后重置']);
  assert.match(await countdowns.first().getAttribute('title'), /\d+:\d+:\d+ 重置/);
  await page.clock.fastForward(60000);
  assert.equal(await countdowns.first().textContent(), '2小时13分后重置');
  await page.clock.fastForward(8100000);
  assert.deepEqual(await countdowns.allTextContents(), ['2天后重置']);
  assert.equal(await stats.locator('.account-stat .account-stat-value').first().textContent(), '—');
  assert.deepEqual(errors, []);
  console.log('PASS: account countdowns follow the focused profile and expire without another quota read');
} finally { await close(); }
