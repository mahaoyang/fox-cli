import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { startFox } from './fox-fixture.mjs';

// The task queue is the tail of the transcript; session tabs form a vertical list attached to the splitter.
const { browser, base, api, close } = await startFox();
const shots = process.env.FOX_SCREENSHOT_DIR;
try {
  const { instance } = await api('instances', { provider: 'codex', name: 'a', codexPath: path.resolve('test/fixtures/codex.mjs') });
  const route = `instances/${instance.id}`;
  for (let i = 0; i < 8; i++) await api(route + '/sessions', {});
  const preload = await readFile(new URL('../../electron/preload.cjs', import.meta.url), 'utf8');
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // Run the real preload with a stand-in for Electron, so its title bar and overrides are the ones measured.
  await page.addInitScript(`(() => {
    const electron = {
      ipcRenderer: { sendSync: name => name === 'window:get-tone' ? 'dark' : { supported: false }, send() {}, on() {}, removeListener() {}, invoke: async () => ({}) },
      contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'foxDesktopStartup') window[name] = value; } }, webUtils: {},
    };
    (function (require, process) { ${preload}
    })(() => electron, { platform: 'win32' });
  })()`);
  await page.goto(base);
  const tabs = page.locator('#session-tabs > .session-tab');
  await tabs.nth(7).waitFor();
  const sessionId = await page.locator('#session-tabs > .active').getAttribute('data-tab-session');

  const shot = name => shots && page.screenshot({ path: path.join(shots, name + '.png') });
  for (const width of [1280, 860, 620]) {
    await page.setViewportSize({ width, height: 850 });
    await page.waitForFunction(() => {
      const strip = document.querySelector('.session-strip').getBoundingClientRect(), rail = document.querySelector('#chat-align').getBoundingClientRect();
      const gap = rail.left + rail.width / 2 - strip.right;
      return gap >= 0 && gap <= 12 && strip.width >= 100 && strip.width <= 200 && strip.left >= 0;
    }, null, { timeout: 3000 });
    const boxes = await tabs.evaluateAll(items => items.map(item => { const r = item.getBoundingClientRect(); return [r.left, r.top]; }));
    assert.ok(boxes.every(([x, y], i) => !i || (x === boxes[i - 1][0] && y > boxes[i - 1][1])), 'tabs stack in one column');
    await shot('tabs-' + width);
  }
  // The new-session button stays pinned at the top while a long list scrolls beneath it.
  await page.setViewportSize({ width: 1280, height: 360 });
  const pinned = await page.evaluate(() => {
    const list = document.querySelector('#session-tabs'), add = document.querySelector('#session-tab-new');
    const before = add.getBoundingClientRect().top;
    list.scrollTop = list.scrollHeight;
    const rect = add.getBoundingClientRect();
    const result = { scrolled: list.scrollTop > 0, moved: rect.top - before, gap: list.getBoundingClientRect().top - rect.bottom };
    list.scrollTop = 0;
    return result;
  });
  assert.ok(pinned.scrolled && pinned.moved === 0 && pinned.gap >= 0, JSON.stringify(pinned));
  await page.setViewportSize({ width: 1280, height: 850 });
  // Dragging the splitter carries the list along, still capped.
  const rail = await page.locator('#chat-align').boundingBox();
  await page.mouse.move(rail.x + rail.width / 2, rail.y + 300);
  await page.mouse.down(); await page.mouse.move(rail.x + 250, rail.y + 300, { steps: 5 }); await page.mouse.up();
  const wide = await page.evaluate(() => { const r = document.querySelector('.session-strip').getBoundingClientRect(), a = document.querySelector('#chat-align').getBoundingClientRect(); return { width: r.width, gap: a.left + a.width / 2 - r.right }; });
  assert.ok(wide.width === 200 && wide.gap >= 0 && wide.gap <= 12, JSON.stringify(wide));
  await shot('tabs-wide');
  await page.locator('#chat-align').press('Home');

  // An open panel goes left of the list and keeps a usable width.
  const beside = await page.evaluate(() => {
    const body = document.querySelector('.chat-body'), bento = document.querySelector('.workspace-bento');
    body.classList.add('flow-open'); body.dispatchEvent(new Event('workspace-open'));
    const panel = bento.getBoundingClientRect(), strip = document.querySelector('.session-strip').getBoundingClientRect();
    body.classList.remove('flow-open');
    return { gap: strip.left - panel.right, width: panel.width, left: panel.left };
  });
  assert.ok(beside.gap >= 0 && beside.width >= 240 && beside.left >= 0, JSON.stringify(beside));
  await page.locator('#chat-align').press('Home');

  // Closing and renaming live in the context menu; a plain or middle click never closes.
  assert.equal(await page.locator('.session-tab .tab-close').count(), 0);
  await tabs.nth(2).hover();
  const hint = page.locator('#app-tooltip').filter({ hasText: '右键可重命名、关闭会话' });
  await hint.waitFor();
  assert.ok((await hint.boundingBox()).x >= (await tabs.nth(2).boundingBox()).x + (await tabs.nth(2).boundingBox()).width, 'the hint never covers neighbouring tabs');
  await shot('tab-hint');
  await tabs.nth(2).click({ button: 'middle' });
  const menu = page.locator('#session-tab-menu');
  await tabs.nth(2).click({ button: 'right' });
  await menu.waitFor();
  await shot('tab-menu');
  assert.ok((await page.request.patch(`${base}/api/instances/${instance.id}/session-title`, { data: { sessionId: await tabs.first().getAttribute('data-tab-session'), title: '后台刷新' } })).ok());
  await tabs.first().getByText('后台刷新').waitFor();
  assert.ok(await menu.isVisible(), 'a background refresh keeps the menu open');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await tabs.count(), 8);
  await tabs.nth(2).click({ button: 'right' });
  await menu.locator('[data-action=rename]').click();
  await page.locator('.tab-label-input').fill('后台改名');
  await page.locator('.tab-label-input').press('Enter');
  await tabs.nth(2).getByText('后台改名').waitFor();
  assert.equal(await page.locator('#session-tabs > .active').getAttribute('data-tab-session'), sessionId, 'renaming a background tab does not select it');
  await tabs.nth(3).click({ button: 'right' });
  await menu.locator('[data-action=close]').click();
  await page.waitForFunction(() => document.querySelectorAll('.session-tab').length === 7);

  const input = page.locator('#prompt-input');
  await input.fill('第一条消息');
  await input.press('Enter');
  await page.locator('#messages > .message.assistant:not(.receiving-preview)').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#cancel-reply').classList.contains('hidden'));
  await api(route + '/queue', { sessionId, action: 'pause' });
  await api(route + '/work-state', { sessionId, value: { queue: [
    { id: 'q1', text: '检查标签宽度' },
    { id: 'q2', text: Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 行：较长的排队内容`).join('\n') },
  ] } }, 'PATCH');
  await page.locator('.queue-row').nth(1).waitFor();
  const layout = await page.evaluate(() => {
    const box = document.querySelector('#messages'), panel = document.querySelector('#prompt-queue');
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const user = rect('#messages > .message.user'), row = rect('.queue-row');
    return { last: box.lastElementChild === panel, left: row.left - user.left, right: row.right - user.right,
      text: rect('.queue-text').left - rect('.message.user .message-bubble').left,
      lines: document.querySelectorAll('.queue-text')[1].clientHeight / parseFloat(getComputedStyle(document.querySelector('.queue-row')).lineHeight) };
  });
  assert.equal(layout.last, true, 'the queue ends the transcript');
  for (const key of ['left', 'right', 'text']) assert.ok(Math.abs(layout[key]) < 1, `queue rows align with user messages (${key}: ${layout[key]})`);
  assert.ok(Math.abs(layout.lines - 3) < .1, `long prompts stop at three lines (${layout.lines})`);
  for (const tone of ['light', 'dark']) {
    await page.evaluate(tone => { document.documentElement.dataset.tone = tone; }, tone);
    await shot('queue-' + tone);
  }

  // Rebuilding the transcript must not detach the queue: that would drop focus from an open editor.
  await page.locator('.queue-row').first().locator('.queue-edit').click();
  await page.locator('.queue-editor:focus').waitFor();
  await shot('queue-edit');
  const kept = await page.evaluate(async () => {
    const { createTranscriptRenderer, clearTranscript } = await import('/features/conversation/transcript-renderer.js');
    const box = document.querySelector('#messages'), panel = document.querySelector('#prompt-queue'), editor = document.activeElement;
    const render = createTranscriptRenderer(), messages = [{ role: 'user', text: 'one' }, { role: 'assistant', text: 'two' }];
    render(box, messages, 0, { busy: true, pending: '<div class="pending-probe"></div>' });
    const order = box.lastElementChild === panel && panel.previousElementSibling.className === 'pending-probe';
    clearTranscript(box);
    return { order, only: box.childElementCount === 1, focus: document.activeElement === editor && editor.classList.contains('queue-editor') };
  });
  assert.deepEqual(kept, { order: true, only: true, focus: true });
  assert.deepEqual(errors, []);
  console.log('PASS browser: vertical tabs hug the splitter with a capped width and close only from the context menu; the queue is the transcript tail and survives redraws');
} finally {
  await close();
}
