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
  const seconds = Math.floor(Date.now() / 1000);
  await page.addInitScript(([id, usage]) => localStorage.setItem('fox-profile-usage', JSON.stringify({ [id]: usage })), [instance.id, { provider: 'codex', fetchedAt: Date.now(), rateLimits: {
    primary: { usedPercent: 38, windowDurationMins: 300, resetsAt: seconds + 2 * 3600 + 14 * 60 + 50 },
    secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: seconds + 5 * 86400 + 23 * 3600 + 45 * 60 + 50 },
  } }]);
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
    // The plus box starts at the session names, less a quarter of its corner radius as optical compensation; the search box fills the rest of the row.
    const add = await page.evaluate(() => {
      const plus = document.querySelector('#session-tab-new').getBoundingClientRect(), search = document.querySelector('#session-search').getBoundingClientRect();
      const range = document.createRange(); range.selectNodeContents(document.querySelector('#session-tabs > .session-tab'));
      return { delta: range.getBoundingClientRect().left - plus.left - parseFloat(getComputedStyle(document.querySelector('#session-tab-new')).borderTopLeftRadius) / 4, plus: [plus.width, plus.height, search.height, plus.top - search.top], search: search.width, slack: document.querySelector('.session-strip').getBoundingClientRect().right - search.right };
    });
    assert.ok(add.plus[0] === add.plus[1] && add.plus[1] === add.plus[2] && add.plus[3] === 0, `${width}: the plus box stays square and level with the search box ${add.plus}`);
    assert.ok(Math.abs(add.delta) < 1 && add.search >= 48 && Math.abs(add.slack) < 1, `${width}: ${JSON.stringify(add)}`);
    // The selected fill frames the reply dot on the left, lines up with the search box on the right, and matches its height.
    const fill = await page.evaluate(() => {
      const tab = document.querySelector('#session-tabs > .active'), box = tab.getBoundingClientRect(), style = getComputedStyle(tab, '::before');
      const search = document.querySelector('#session-search').getBoundingClientRect();
      return [parseFloat(style.left) + 8 - parseFloat(getComputedStyle(tab.querySelector('.tab-dot')).left), box.right - parseFloat(style.right) - search.right, parseFloat(style.height) - search.height];
    });
    assert.ok(fill.every(value => Math.abs(value) < 1), `${width}: ${fill}`);
    // No toolbar row pushes the list and transcript down.
    const bar = await page.evaluate(() => ({ row: document.querySelector('.chat-toolbar').getBoundingClientRect().height, list: document.querySelector('#session-tab-new').getBoundingClientRect().top }));
    assert.ok(bar.row === 0 && bar.list < 70, `${width}: ${JSON.stringify(bar)}`);
    // Footer groups are split by lines, but no row begins with one and every row starts at the same edge.
    const rows = await page.evaluate(() => {
      const status = document.querySelector('.usage-status'), left = status.getBoundingClientRect().left;
      const line = item => getComputedStyle(item, '::before').display !== 'none' && getComputedStyle(item, '::before').borderInlineStartStyle === 'solid';
      const items = [...status.children].filter(item => item.offsetWidth);
      return { lines: items.filter(line).length, breaks: items.filter(item => item.matches('.starts-row')).map(item => ({
        line: line(item), offset: item.getBoundingClientRect().left + (item.matches('.composer-action, .session-channel-controls') ? 3 : 0) - left })) };
    });
    assert.ok(rows.breaks.length && rows.breaks.every(row => !row.line && Math.abs(row.offset) < 1), `${width}: ${JSON.stringify(rows)}`);
    if (rows.breaks.length === 1) assert.equal(rows.lines, 4, 'model, usage, context and tools each follow a line');
    await shot('tabs-' + width);
  }
  assert.deepEqual(await page.evaluate(() => ['#background-tasks', '#session-playlist-btn'].filter(id => document.querySelector(id)?.offsetWidth)), ['#background-tasks'],
    'background insertion remains available when idle');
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

  // Searching matches names loosely, best first, Esc restores the list, and opening a session the search hides clears it.
  const search = page.locator('#session-search'), shown = page.locator('#session-tabs > .session-tab:not(.hidden)');
  const named = await tabs.nth(3).getAttribute('data-tab-session');
  assert.ok((await page.request.patch(`${base}/api/instances/${instance.id}/session-title`, { data: { sessionId: named, title: 'Fox 搜索目标' } })).ok());
  await tabs.nth(3).getByText('Fox 搜索目标').waitFor();
  await search.fill(' fox 搜');
  assert.deepEqual(await shown.evaluateAll(items => items.map(item => item.dataset.tabSession)), [named]);
  await shot('tab-search');
  await search.press('Escape');
  assert.deepEqual([await search.inputValue(), await shown.count()], ['', 8]);
  // Pinyin with swapped words; the better match shows above although it comes later in the list, and Enter opens it.
  const loose = await tabs.nth(1).getAttribute('data-tab-session');
  assert.ok((await page.request.patch(`${base}/api/instances/${instance.id}/session-title`, { data: { sessionId: loose, title: '目标与搜索记录' } })).ok());
  await tabs.nth(1).getByText('目标与搜索记录').waitFor();
  await search.fill('搜索目标');
  assert.deepEqual(await shown.evaluateAll(items => items.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(item => item.dataset.tabSession)), [named, loose]);
  await shot('tab-search-ranked');
  await search.fill('mubiao fox');
  await search.press('Enter');
  await page.locator(`.session-tab.active[data-tab-session="${named}"]`).waitFor();
  await search.press('Escape');
  assert.deepEqual(await tabs.evaluateAll(items => items.map(item => item.style.order)), Array(8).fill(''));
  await tabs.nth(7).click();
  await page.locator(`.session-tab.active[data-tab-session="${sessionId}"]`).waitFor();
  await search.fill('fox');
  await shown.first().click();
  await page.locator(`.session-tab.active[data-tab-session="${named}"]`).waitFor();
  assert.deepEqual([await search.inputValue(), await shown.count()], ['fox', 1], 'opening a result keeps the search');
  await search.press('Escape');
  await tabs.nth(7).click();
  await page.locator(`.session-tab.active[data-tab-session="${sessionId}"]`).waitFor();

  // Closing and renaming live in the context menu; a plain or middle click never closes.
  assert.equal(await page.locator('.session-tab .tab-close').count(), 0);
  // Every footer hover says what it is on the first line and stays short enough to read at a glance.
  const hovers = await page.locator('.usage-status :is(button, #context-usage)[title]').evaluateAll(nodes => nodes.filter(node => node.offsetWidth && !node.closest('.effort-menu')).map(node => [node.id, node.title]));
  assert.ok(hovers.length >= 8, JSON.stringify(hovers));
  for (const [id, title] of hovers) {
    const lines = title.split('\n');
    assert.ok(lines.length <= 6 && lines[0].length <= 32 && lines.every(line => line && line.length <= 44), `${id}: ${title}`);
  }
  for (const id of ['current-model', 'credit-usage', 'context-usage', 'compact-threshold-display']) {
    await page.locator('#' + id).hover();
    await page.locator('#app-tooltip:not(.hidden)').waitFor({ timeout: 3000 });
    if (id === 'credit-usage') {
      const tip = await page.locator('#app-tooltip').evaluate(node => {
        const rows = [...node.querySelectorAll('.tip-row')].map(row => [...row.children]);
        return { rows: rows.map(row => row.map(cell => cell.textContent)), lefts: rows.map(row => Math.round(row[2].getBoundingClientRect().left)), heights: rows.flat().map(cell => cell.getClientRects().length) };
      });
      assert.deepEqual(tip.rows.map(row => row.map(cell => cell.replace(/1\d分/, '1x分'))), [['5 小时', '62%', '2小时1x分后重置'], ['每周', '40%', '5天23小时后重置']]);
      assert.ok(tip.lefts[0] === tip.lefts[1] && tip.heights.every(count => count === 1), 'countdowns line up in one column and never wrap: ' + JSON.stringify(tip));
    }
    await shot('hover-' + id);
    await page.mouse.move(700, 300);
  }
  await tabs.nth(2).hover();
  const hint = page.locator('#app-tooltip').filter({ hasText: '右键可重命名、打开目录、清空、关闭' });
  await hint.waitFor();
  assert.ok((await hint.boundingBox()).x >= (await tabs.nth(2).boundingBox()).x + (await tabs.nth(2).boundingBox()).width, 'the hint never covers neighbouring tabs');
  const parts = await hint.evaluate(tip => ({ name: tip.querySelector('b')?.textContent, note: tip.querySelector('small')?.textContent, left: tip.getBoundingClientRect().left,
    rail: (r => r.left + r.width / 2)(document.querySelector('#chat-align').getBoundingClientRect()) }));
  assert.ok(/ · a$/.test(parts.name) && parts.note === '右键可重命名、打开目录、清空、关闭' && parts.left > parts.rail, JSON.stringify(parts));
  await shot('tab-hint');
  await tabs.nth(2).click({ button: 'middle' });
  const menu = page.locator('#session-tab-menu');
  await tabs.nth(2).click({ button: 'right' });
  await menu.waitFor();
  await shot('tab-menu');
  // Over window glass every overlay is about as see-through as the window, and nothing underneath shows through it.
  const pixels = async selector => {
    const box = await page.locator(selector).boundingBox();
    const image = (await page.screenshot({ omitBackground: true, animations: 'disabled' })).toString('base64');
    return page.evaluate(async ([image, box]) => {
      const picture = new Image(); picture.src = 'data:image/png;base64,' + image; await picture.decode();
      const canvas = document.createElement('canvas'); canvas.width = picture.width; canvas.height = picture.height;
      const context = canvas.getContext('2d'); context.drawImage(picture, 0, 0);
      // A strip along the inner left edge: clear of the overlay's own text, but on top of what lies beneath.
      const strip = context.getImageData(Math.ceil(box.x) + 1, box.y + 14, 2, box.height - 28).data, alpha = [];
      for (let i = 3; i < strip.length; i += 4) alpha.push(strip[i] / 255);
      return { min: Math.min(...alpha), max: Math.max(...alpha) };
    }, [image, box]);
  };
  const glass = on => page.evaluate(on => {
    const root = document.documentElement;
    if (on) root.dataset.glass = 'on'; else delete root.dataset.glass;
    root.style.setProperty('--desktop-bg-opacity', on ? '50%' : '100%');
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, on);
  const seeThrough = async selector => {
    const { min, max } = await pixels(selector);
    assert.ok(min >= .48 && max <= .7 && max - min < .02, `${selector} is one clear sheet over glass (${min}–${max})`);
  };
  await glass(true);
  await seeThrough('#session-tab-menu');
  await glass(false);
  assert.ok((await page.request.patch(`${base}/api/instances/${instance.id}/session-title`, { data: { sessionId: await tabs.first().getAttribute('data-tab-session'), title: '后台刷新' } })).ok());
  await tabs.first().getByText('后台刷新').waitFor();
  assert.ok(await menu.isVisible(), 'a background refresh keeps the menu open');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await glass(true);
  await page.locator('#current-model').click();
  await page.locator('#model-menu:not(.hidden)').waitFor();
  await seeThrough('#model-menu');
  await shot('glass-model');
  await page.keyboard.press('Escape');
  await page.locator('#context-usage').hover();
  await page.locator('#app-tooltip:not(.hidden)').waitFor();
  await seeThrough('#app-tooltip');
  await page.locator('#runtime-open').click();
  await page.locator('#runtime-modal .modal-card').waitFor();
  await seeThrough('#runtime-modal .modal-card');
  async function checkTopFade(selector) {
    for (const reducedMotion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion });
      const fades = await page.evaluate(async selector => {
        const box = document.querySelector(selector), pad = box.appendChild(document.createElement('div')), read = [];
        pad.style.height = '3000px';
        const before = box.scrollTop;
        for (const top of [400, 14, 0]) {
          box.scrollTop = top;
          await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
          read.push([box.scrollTop, parseFloat(getComputedStyle(box).getPropertyValue('--top-fade'))]);
        }
        pad.remove(); box.scrollTop = before;
        return read;
      }, selector);
      assert.deepEqual([fades[0][1], ...fades.slice(1)], [28, [14, 14], [0, 0]], `${reducedMotion}: ${fades}`);
    }
    await page.emulateMedia({ reducedMotion: null });
  }
  // Pressing, opening and picking with the mouse never flashes the focus ring; the keyboard still gets one.
  await page.locator('[data-settings-tab=sessions]').click();
  const select = page.locator('#cli-templates .theme-select').nth(1);
  await select.waitFor();
  await checkTopFade('.settings-panels');
  const lower = await page.locator('.settings-panels').evaluate(async box => {
    const pad = box.appendChild(document.createElement('div')), values = [];
    pad.style.height = '1800px';
    for (const distance of [180, 14, 0]) {
      box.scrollTop = box.scrollHeight - box.clientHeight - distance;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      values.push(parseFloat(getComputedStyle(box).getPropertyValue('--bottom-fade')));
    }
    pad.remove();
    box.scrollTop = 0;
    return values;
  });
  assert.deepEqual(lower.map(Math.round), [28, 14, 0]);
  await select.hover();
  const looks = [];
  // Sample settled styles only; a fixed delay catches the colour transition midway on a loaded machine.
  const look = async () => { looks.push(await select.evaluate(async node => {
    const frames = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    for (await frames(); node.getAnimations().length; await frames()) await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    const { borderColor, backgroundColor, boxShadow, outlineStyle } = getComputedStyle(node); return [borderColor, backgroundColor, boxShadow, outlineStyle].join(' | '); })); };
  await look();
  await page.mouse.down(); await look();
  await page.mouse.up(); await look();
  await seeThrough('#theme-select-menu');
  await page.locator('#theme-select-menu [aria-selected=true]').click(); await select.hover(); await look();
  // Saving briefly disables the control: it must not blink, and the keyboard focus returns.
  await page.route('**/api/settings', async route => { if (route.request().method() === 'PATCH') await new Promise(resolve => setTimeout(resolve, 100)); await route.continue(); });
  await select.click();
  await page.evaluate(() => { const node = document.querySelectorAll('#cli-templates .theme-select')[1]; window.dimmest = 1; window.wasDisabled = false;
    (function watch() { window.dimmest = Math.min(window.dimmest, Number(getComputedStyle(node).opacity)); window.wasDisabled ||= node.disabled; if (!window.stopWatch) requestAnimationFrame(watch); })(); });
  await page.locator('#theme-select-menu [aria-selected=false]').first().click(); await select.hover();
  await page.waitForFunction(() => window.wasDisabled && !document.querySelectorAll('#cli-templates .theme-select')[1].disabled);
  await look();
  assert.deepEqual(await page.evaluate(() => { window.stopWatch = true; return [window.dimmest, document.activeElement === document.querySelectorAll('#cli-templates .theme-select')[1]]; }), [1, true]);
  await page.unroute('**/api/settings');
  assert.equal(new Set(looks).size, 1, looks.join('\n'));
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Escape'); await look();
  assert.notEqual(looks.at(-1), looks[0], 'keyboard focus stays visible');
  await page.locator('#runtime-close').click();
  await glass(false);
  assert.equal(await page.locator('[style*="clip-path: path"], [style*="--glass-cut"], [data-glass-sheet], [data-glass-under]').count(), 0, 'closing overlays restores what they cut');
  assert.equal(await tabs.count(), 8);
  await tabs.nth(2).click({ button: 'right' });
  await menu.locator('[data-action=rename]').click();
  await page.locator('.tab-label-input').fill('后台改名');
  await page.locator('.tab-label-input').press('Enter');
  await tabs.nth(2).getByText('后台改名').waitFor();
  assert.equal(await page.locator('#session-tabs > .active').getAttribute('data-tab-session'), sessionId, 'renaming a background tab does not select it');
  // Folder and clear act on the tab under the pointer, never on the open conversation.
  const target = await tabs.nth(2).getAttribute('data-tab-session'), opened = [];
  await page.route('**/open-directory', route => { opened.push(route.request().postDataJSON()); return route.fulfill({ json: {} }); });
  await tabs.nth(2).click({ button: 'right' });
  await menu.locator('[data-action=folder]').click();
  await page.waitForTimeout(100);
  assert.deepEqual(opened, [{ target: 'session', sessionId: target }]);
  const dialog = page.getByRole('dialog', { name: '清空「后台改名」' });
  await tabs.nth(2).click({ button: 'right' });
  await menu.locator('[data-action=clear]').click();
  await dialog.getByRole('button', { name: '取消' }).click();
  assert.equal(await tabs.nth(2).getAttribute('data-tab-session'), target, 'cancelling keeps the conversation');
  await tabs.nth(2).click({ button: 'right' });
  await menu.locator('[data-action=clear]').click();
  await dialog.getByRole('button', { name: '清空消息' }).click();
  await page.waitForFunction(old => { const tab = document.querySelectorAll('.session-tab')[2]; return tab.dataset.tabSession !== old && tab.textContent === '后台改名' && !tab.classList.contains('is-working'); }, target);
  assert.equal(await page.locator('#session-tabs > .active').getAttribute('data-tab-session'), sessionId, 'clearing a background tab keeps the open conversation');
  await tabs.nth(3).click({ button: 'right' });
  await menu.locator('[data-action=close]').click();
  await page.waitForFunction(() => document.querySelectorAll('.session-tab').length === 7);

  const input = page.locator('#prompt-input');
  await input.fill('第一条消息');
  await input.press('Enter');
  await page.locator('#messages > .message.assistant:not(.receiving-preview)').first().waitFor();
  await page.waitForFunction(() => document.querySelector('#cancel-reply').classList.contains('hidden'));
  await checkTopFade('#messages');
  await api(route + '/queue', { sessionId, action: 'pause' });
  await api(route + '/work-state', { sessionId, value: { queue: [
    { id: 'q1', text: '检查标签宽度' },
    { id: 'q2', text: Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 行：较长的排队内容`).join('\n') },
  ] } }, 'PATCH');
  await page.locator('.queue-row').nth(1).waitFor();
  // The copy under the pointer hangs off <body>; it must look exactly like the row it was lifted from.
  for (const [selector, column] of [['.queue-row', '.queue-edit'], ['.session-tab', null]]) {
    const row = page.locator(selector).first();
    await row.scrollIntoViewIfNeeded();
    const shape = node => {
      const box = node.getBoundingClientRect();
      return [box.width, box.height, ...[...node.querySelectorAll('*')].filter(child => child.getClientRects().length).flatMap(child => {
        const r = child.getBoundingClientRect(); return [r.left - box.left, r.top - box.top, r.width, r.height];
      })].map(value => Math.round(value));
    };
    const before = await row.evaluate(shape);
    const box = await (column ? row.locator(column) : row).boundingBox();
    await page.mouse.move(box.x + 40, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 46, box.y + 16, { steps: 3 });
    await page.mouse.move(box.x + 52, box.y + 18, { steps: 3 });
    const copy = page.locator(`body > ${selector}.sortable-drag`);
    await copy.waitFor();
    const after = await copy.evaluate(shape);
    await shot('drag' + selector);
    await page.mouse.move(box.x + 40, box.y + 10, { steps: 3 });
    await page.mouse.up();
    await copy.waitFor({ state: 'detached' });
    assert.deepEqual(after, before, `${selector} keeps its layout while dragged`);
  }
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

  // One click does nothing: the row itself drags, and editing takes a double click.
  const rowIds = () => page.locator('.queue-row').evaluateAll(rows => rows.map(row => row.dataset.queueId));
  await page.locator('.queue-row').first().locator('.queue-edit').click();
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.queue-editor').count(), 0, 'one click never opens the editor');
  for (const expected of [['q2', 'q1'], ['q1', 'q2']]) {
    const from = await page.locator('.queue-row').first().locator('.queue-text').boundingBox(), to = await page.locator('.queue-row').last().boundingBox();
    await page.mouse.move(from.x + 20, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 30, to.y + to.height * .9, { steps: 25 });
    await page.waitForTimeout(250);
    await page.mouse.up();
    await page.waitForFunction(ids => [...document.querySelectorAll('.queue-row')].map(row => row.dataset.queueId).join() === ids, expected.join(), { timeout: 5000 });
    // Wait out the pause and resume around the saved order.
    await page.waitForTimeout(400);
    assert.deepEqual(await rowIds(), expected, 'the dropped order sticks');
    assert.equal(await page.locator('.queue-editor').count(), 0, 'dropping never opens the editor');
  }

  // Rebuilding the transcript must not detach the queue: that would drop focus from an open editor.
  await page.locator('.queue-row').first().locator('.queue-edit').dblclick();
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
