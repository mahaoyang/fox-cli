import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

// The selection fill glides between session rows, survives re-renders and carries on when interrupted.
const { browser, base, api, close } = await startFox();
try {
  const { instance } = await api('instances', { name: '切换动画', simulation: true });
  const { instance: other } = await api('instances', { name: '另一账号', simulation: true });
  for (let i = 0; i < 5; i++) await api(`instances/${instance.id}/sessions`, {});
  await api(`instances/${other.id}/sessions`, {});
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } }), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base);
  await page.locator('.session-tab.active').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.session-tab').length >= 6);
  // Clicks inside the page and reads the fill in the same frame, so timing cannot blur the result.
  await page.evaluate(() => {
    window.slides = tab => tab.getAnimations({ subtree: true }).filter(a => a.effect.pseudoElement === '::before' && !(a instanceof CSSTransition));
    window.fillTop = tab => tab.getBoundingClientRect().top + new DOMMatrixReadOnly(getComputedStyle(tab, '::before').transform.replace('none', '')).m42;
    window.rows = () => [...document.querySelectorAll('.session-tab')];
  });
  const first = await page.evaluate(() => {
    const old = document.querySelector('.session-tab.active');
    const own = rows().filter(tab => tab.dataset.profile === old.dataset.profile), at = own.indexOf(old);
    const target = own[at + 2] || own[at - 2];
    const from = old.getBoundingClientRect().top;
    target.click();
    const [slide] = slides(target);
    slide.pause();
    const start = fillTop(target);
    slide.currentTime = 60;
    const middle = fillTop(target), end = target.getBoundingClientRect().top;
    const oldFill = getComputedStyle(old, '::before').backgroundColor;
    // Changing direction half way starts from the visible position.
    old.click();
    const [back] = slides(old);
    back.pause();
    const result = { active: old.classList.contains('active'), from, start, middle, end, oldFill, resumed: fillTop(old), left: slides(target).length };
    back.play();
    return result;
  });
  assert.ok(Math.abs(first.start - first.from) < 1, 'the fill leaves from the old row');
  assert.ok((first.middle - first.start) * (first.end - first.middle) > 0, 'the fill travels between the rows');
  assert.equal(first.oldFill, 'rgba(0, 0, 0, 0)', 'the old row leaves no trail');
  assert.ok(first.active && Math.abs(first.resumed - first.middle) < 1, 'an interrupted slide continues from where it is');
  assert.equal(first.left, 0, 'only one fill moves');
  await page.waitForFunction(() => !rows().some(tab => slides(tab).length));

  // Far apart, the fill fades between the two places instead of flying over the rows in between.
  const far = await page.evaluate(async () => {
    const own = rows().filter(tab => tab.dataset.profile === document.querySelector('.session-tab.active').dataset.profile);
    const fill = tab => getComputedStyle(tab, '::before'), a = own[0], b = own.at(-1);
    a.click();
    await Promise.all(rows().flatMap(slides).map(s => s.finished.catch(() => {})));
    const color = fill(a).backgroundColor;
    // An animated oklch colour reads back as oklab. Lightness and alpha are the same in both.
    const strength = value => { const parts = value.match(/[\d.]+/g); return `${parts[0]} ${parts.at(-1)}`; };
    b.click();
    const running = [...slides(a), ...slides(b)];
    for (const s of running) { s.pause(); s.currentTime = 110; }
    const old = Number(fill(a).opacity), next = Number(fill(b).opacity);
    const result = { rows: own.length, partial: old > .2 && old < .8 && next > .05 && next < .8,
      held: strength(fill(a).backgroundColor) === strength(color), still: fill(a).transform === 'none' && fill(b).transform === 'none' };
    // Going back half way resumes both fades from what is visible.
    a.click();
    for (const s of [...slides(a), ...slides(b)]) { s.pause(); s.currentTime = 0; }
    result.resumed = Math.abs(Number(fill(a).opacity) - old) < .02 && Math.abs(Number(fill(b).opacity) - next) < .02;
    const last = [...slides(a), ...slides(b)];
    for (const s of last) s.play();
    await Promise.all(last.map(s => s.finished));
    // Leaving for a distant tab while the fill is still sliding fades it where it is, without a jump.
    own.at(-2).click();
    await Promise.all(rows().flatMap(slides).map(s => s.finished.catch(() => {})));
    b.click();
    const [slide] = slides(b);
    slide.pause(); slide.currentTime = 60;
    const caught = fillTop(b);
    a.click();
    const fades = slides(b);
    for (const s of fades) { s.pause(); s.currentTime = 0; }
    result.caught = Math.abs(fillTop(b) - caught) < 1 && Math.abs(caught - b.getBoundingClientRect().top) > 1;
    for (const s of fades) s.finish();
    await Promise.all(rows().flatMap(slides).map(s => s.finished.catch(() => {})));
    return { ...result, end: fill(a).opacity, cleared: fill(b).backgroundColor };
  });
  assert.ok(far.rows >= 5, 'enough rows to be far apart');
  assert.deepEqual({ ...far, rows: 0 }, { rows: 0, partial: true, held: true, still: true, resumed: true, caught: true, end: '1', cleared: 'rgba(0, 0, 0, 0)' });

  const crossed = await page.evaluate(id => {
    const target = rows().find(tab => tab.dataset.profile === id);
    target.click();
    return { active: target.classList.contains('active'), slides: slides(target).length };
  }, other.id);
  assert.deepEqual(crossed, { active: true, slides: 1 }, 'switching accounts slides as well');

  // The conversation fades in, drifting the same way as the selection, and an interrupted entrance never stacks.
  const entered = await page.evaluate(async id => {
    const box = document.querySelector('#messages');
    const entrances = () => box.getAnimations().filter(a => !(a instanceof CSSAnimation) && a.effect.getKeyframes().some(k => 'opacity' in k));
    async function open(tab) {
      tab.click();
      for (let i = 0; i < 300 && !entrances().length; i++) await new Promise(requestAnimationFrame);
      const list = entrances(), [entrance] = list;
      if (!entrance) return { count: 0 };
      const { delay, duration } = entrance.effect.getTiming(), style = getComputedStyle(box);
      // Sample the painted fade: it has to stay visibly partial for a good part of the entrance.
      const at = part => { entrance.currentTime = delay + duration * part; return Number(style.opacity); };
      entrance.pause();
      const half = at(.4), start = at(0), drift = Math.sign(parseFloat(style.translate.split(' ')[1]));
      entrance.play();
      return { count: list.length, opacity: start, gradual: half > .3 && half < .7, drift };
    }
    const own = rows().filter(tab => tab.dataset.profile !== id);
    await open(own[0]);
    const down = await open(own.at(-1)), up = await open(own[0]);
    await Promise.all(entrances().map(a => a.finished));
    return { down, up, opacity: getComputedStyle(box).opacity, translate: getComputedStyle(box).translate };
  }, other.id);
  assert.deepEqual(entered, { down: { count: 1, opacity: 0, gradual: true, drift: 1 }, up: { count: 1, opacity: 0, gradual: true, drift: -1 }, opacity: '1', translate: 'none' });

  // The old rows stay exactly where they were while they fade, cannot be used and are removed afterwards.
  const left = await page.evaluate(async id => {
    const box = document.querySelector('#messages'), own = rows().filter(tab => tab.dataset.profile !== id);
    const row = box.querySelector('[data-message-key], .empty-chat'), before = row.getBoundingClientRect();
    own.at(-1).click();
    const layer = document.querySelector('.messages.is-leaving'), [fade] = layer.getAnimations();
    fade.pause(); fade.currentTime = 0;
    const after = row.getBoundingClientRect();
    const result = { moved: layer.contains(row), inert: layer.inert, tail: !!box.querySelector('[data-transcript-tail]'),
      shift: Math.max(Math.abs(after.top - before.top), Math.abs(after.left - before.left), Math.abs(after.width - before.width)) };
    fade.play();
    await fade.finished;
    await new Promise(requestAnimationFrame);
    return { ...result, remaining: document.querySelectorAll('.messages.is-leaving').length };
  }, other.id);
  assert.ok(left.shift < 1, `the old rows do not jump: ${left.shift}`);
  assert.deepEqual({ ...left, shift: 0 }, { moved: true, inert: true, tail: true, shift: 0, remaining: 0 });

  // Menus above the composer rise; dialogs stay painted while they fade out, and tabs inside them slide.
  await page.locator('#cli-select').click();
  assert.deepEqual(await page.locator('#target-menu').evaluate(menu => menu.getAnimations().map(a => a.animationName)), ['popover-rise']);
  await page.keyboard.press('Escape');
  await page.mouse.click(700, 300);
  async function checkDialog(open, dialog, close, tab) {
    await page.locator(open).click();
    await page.waitForFunction(selector => !document.querySelector(selector + ' .modal-card').getAnimations().length, dialog);
    const moved = await page.evaluate(selector => {
      const target = document.querySelector(selector), old = target.parentElement.querySelector('[aria-selected="true"]');
      target.click();
      const [slide] = slides(target);
      slide.pause();
      const matrix = new DOMMatrixReadOnly(getComputedStyle(target, '::before').transform), a = old.getBoundingClientRect(), b = target.getBoundingClientRect();
      const error = Math.max(Math.abs(matrix.m41 - (a.left - b.left)), Math.abs(matrix.m42 - (a.top - b.top)));
      slide.play();
      return { selected: target.getAttribute('aria-selected'), slides: slides(target).length, fromOldTab: error < 1.5 };
    }, `${dialog} ${tab}`);
    assert.deepEqual(moved, { selected: 'true', slides: 1, fromOldTab: true }, dialog + ' tabs slide');
    const closing = await page.evaluate(([dialog, close]) => {
      document.querySelector(close).click();
      const modal = document.querySelector(dialog), style = getComputedStyle(modal);
      return { hidden: modal.classList.contains('hidden'), painted: style.display !== 'none', clicks: style.pointerEvents,
        card: modal.querySelector('.modal-card').getAnimations().map(a => a.animationName) };
    }, [dialog, close]);
    assert.deepEqual(closing, { hidden: true, painted: true, clicks: 'none', card: ['modal-card-out'] }, dialog + ' fades out');
    await page.waitForFunction(selector => getComputedStyle(document.querySelector(selector)).display === 'none', dialog);
  }
  await checkDialog('#runtime-open', '#runtime-modal', '#runtime-close', '[data-settings-tab="storage"]');
  await page.evaluate(() => {
    document.documentElement.dataset.videoTools = 'on';
    document.documentElement.dataset.glass = 'on';
  });
  await checkDialog('#channels-open', '#channels-modal', '#channels-close', '[data-tab="keys"]');

  await page.waitForFunction(() => !document.querySelector('[data-glass-sheet], [data-glass-under]'));
  await page.evaluate(() => { delete document.documentElement.dataset.glass; });

  // Dialogs created on demand fade out as well, answer at once and are removed afterwards.
  const confirmed = await page.evaluate(async () => {
    const { confirmAction } = await import('/ui/dom.js');
    const answer = confirmAction({ title: '确认', body: '' });
    await new Promise(requestAnimationFrame);
    const modal = document.querySelector('.app-confirm');
    modal.querySelector('[data-confirm]').click();
    const card = modal.querySelector('.modal-card').getAnimations().map(a => a.animationName);
    const result = { answer: await answer, card, painted: modal.isConnected && getComputedStyle(modal).display !== 'none' };
    // A second confirmation right behind it is the only dialog, although the first is still fading.
    const second = confirmAction({ title: '再次确认', body: '' });
    await Promise.resolve(); await Promise.resolve();
    result.dialogs = document.querySelectorAll('.app-confirm[role="dialog"]').length;
    result.titles = document.querySelectorAll('#app-confirm-title').length;
    document.querySelector('.app-confirm:not(.hidden) [data-cancel]').click();
    result.second = await second;
    return result;
  });
  assert.deepEqual(confirmed, { answer: true, card: ['modal-card-out'], painted: true, dialogs: 1, titles: 1, second: false });
  await page.waitForFunction(() => !document.querySelector('.app-confirm'));

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#runtime-open').click();
  assert.equal(await page.evaluate(() => {
    document.querySelector('#runtime-close').click();
    return getComputedStyle(document.querySelector('#runtime-modal')).display;
  }), 'none', 'reduced motion disables the exit transition');
  const still = await page.evaluate(() => {
    const target = rows().find(tab => !tab.classList.contains('active'));
    target.click();
    return { active: target.classList.contains('active'), slides: slides(target).length,
      entrance: document.querySelector('#messages').getAnimations().filter(a => !(a instanceof CSSAnimation)).length,
      leaving: document.querySelectorAll('.messages.is-leaving').length };
  });
  assert.deepEqual(still, { active: true, slides: 0, entrance: 0, leaving: 0 }, 'reduced motion switches at once');
  assert.deepEqual(errors, []);
  console.log('Session tab motion passed');
} finally { await close(); }
