import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

const { browser, base, api, close } = await startFox({ FOX_DISABLED_COMPONENTS: 'account-usage' });
const release = Promise.withResolvers();
try {
  const { instance } = await api('instances', { simulation: true });
  const route = 'instances/' + instance.id;
  const { sessionId } = await api(route + '/sessions', {});
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/components', intercepted => intercepted.abort());
  await page.addInitScript(() => {
    const Native = window.EventSource;
    window.EventSource = class {
      constructor(url) {
        this.url = url;
        this.handlers = [];
        this.resume();
        if (url.includes('/api/events/')) window.profileEvents = this;
      }
      addEventListener(type, handler) {
        this.handlers.push([type, handler]);
        this.source.addEventListener(type, handler);
      }
      resume() {
        this.source = new Native(this.url);
        for (const [type, handler] of this.handlers) this.source.addEventListener(type, handler);
        this.source.addEventListener('ready', () => { this.ready = true; });
      }
      close() { this.source.close(); this.ready = false; }
    };
  });

  const blocked = Promise.withResolvers();
  let hold = true;
  await page.route('**/select-session', async intercepted => {
    if (!hold || !intercepted.request().postDataJSON().connect) return intercepted.continue();
    hold = false;
    await api(route + '/prompt', { sessionId, text: 'first message' });
    const response = await intercepted.fetch();
    blocked.resolve(await response.json());
    await release.promise;
    await intercepted.fulfill({ response });
  });
  const connected = page.waitForResponse(response => response.url().endsWith('/select-session') && response.request().postDataJSON().connect);
  await page.goto(base);
  await page.waitForFunction(() => window.profileEvents?.ready);
  assert.ok((await blocked.promise).events.length);
  await api(route + '/prompt', { sessionId, text: 'concurrent message' });
  const message = page.locator('#messages .message.user').filter({ hasText: 'concurrent message' });
  await message.waitFor();
  release.resolve();
  await connected;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await message.count(), 1);
  assert.equal(await page.locator('#credit-usage').count(), 0);

  const save = value => api(route + '/work-state', { sessionId, value }, 'PATCH');
  await page.evaluate(() => window.profileEvents.close());
  await api(route + '/queue', { sessionId, action: 'pause' });
  await save({ draft: 'offline draft', queue: [{ id: 'offline', text: 'offline text' }] });
  await page.evaluate(() => window.profileEvents.resume());
  const queued = page.locator('[data-queue-id="offline"]');
  await queued.waitFor();
  await page.waitForFunction(() => document.querySelector('#prompt-input').value === 'offline draft');

  // Simulate a second writer deleting the row with this editor still dirty.
  await page.evaluate(() => window.profileEvents.close());
  await save({ draft: 'remote draft', queue: [] });
  const unblock = Promise.withResolvers();
  await page.route('**/work-state', async intercepted => {
    if (intercepted.request().method() === 'PATCH') await unblock.promise;
    await intercepted.continue();
  });
  const input = page.locator('#prompt-input');
  await input.fill('unsaved local draft');
  const fetched = page.waitForResponse(response => response.url().includes('/work-state?'));
  await page.evaluate(() => window.profileEvents.resume());
  await fetched;
  unblock.resolve();
  await queued.waitFor({ state: 'detached' });
  assert.equal(await input.evaluate(el => el.value), 'unsaved local draft');
  assert.deepEqual(errors, []);
  console.log('PASS: delayed selection, live replies, disabled components, reconnect after offline queue changes and dirty drafts');
} finally {
  release.resolve();
  await close();
}
