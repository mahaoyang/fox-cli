import assert from 'node:assert/strict';
import { readPublicAsset } from './fixture-files.mjs';
import { acquireBrowser } from './fox-fixture.mjs';

// Opening and closing transcript sections glides the rows without disturbing the reading position.
const { browser, releaseBrowser } = await acquireBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://fox.test/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="/ui/index.css"><div id="messages" class="messages" style="position:relative;height:500px;overflow:auto"></div><script src="/vendor/marked.js"></script><script src="/vendor/purify.js"></script>' });
    const contentType = pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.svg') ? 'image/svg+xml' : 'text/javascript';
    await route.fulfill({ contentType, body: await readPublicAsset(pathname) }).catch(() => {});
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async () => {
    const { createTranscriptViewport } = await import('/features/conversation/transcript-viewport.js');
    const { createStepGroups } = await import('/features/conversation/step-groups.js');
    const { transcriptKey } = await import('/features/conversation/transcript-key.js');
    const box = window.box = document.querySelector('#messages');
    const messages = [...Array.from({ length: 6 }, (_, i) => ({ role: 'user', messageId: 'u' + i, text: 'row ' + i })),
      ...Array.from({ length: 3 }, (_, i) => ({ role: 'tool', toolCallId: 't' + i })), { role: 'assistant', messageId: 'end' }];
    const records = new Map(messages.map((message, index) => {
      const tool = message.role === 'tool', node = document.createElement(tool ? 'details' : 'div');
      node.className = tool ? 'tool-card output-detail' : 'message';
      node.dataset.messageKey = transcriptKey(message, index);
      if (tool) { node.dataset.detail = String(index); node.innerHTML = '<summary class="transcript-disclosure">tool</summary><pre style="height:120px">body</pre>'; }
      else { node.style.height = '70px'; node.textContent = message.text || 'end'; }
      return [transcriptKey(message, index), { node }];
    }));
    const viewport = window.viewport = createTranscriptViewport(box);
    viewport.begin('a');
    createStepGroups()({ box, messages, start: 0, quiet: 'fold', busy: false, records, expanded: new Set() });
    viewport.end();
    window.top_ = node => node.getBoundingClientRect().top;
    window.waitFrames = n => new Promise(done => { const tick = () => n-- ? requestAnimationFrame(tick) : done(); tick(); });
    window.moving = () => box.getAnimations({ subtree: true }).filter(a => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation));
  });
  // Clicks, then freezes the start of the glide and compares it with the places before the click.
  const click = selector => page.evaluate(async selector => {
    const control = box.querySelector(selector), last = box.lastElementChild, arrow = control.querySelector('svg');
    const before = { control: top_(control), last: top_(last) };
    control.click();
    await waitFrames(2);
    const animations = moving();
    for (const animation of animations) { animation.pause(); animation.currentTime = 0; }
    const start = { control: top_(control), last: top_(last) };
    const faded = animations.filter(a => a.effect.getKeyframes().some(k => 'opacity' in k)).length;
    for (const animation of animations) animation.play();
    await Promise.allSettled(moving().map(animation => animation.finished));
    return { before, start, end: { control: top_(control), last: top_(last) }, faded, count: animations.length, left: moving().length,
      sameArrow: arrow === control.querySelector('svg'), scroll: box.scrollTop, max: box.scrollHeight - box.clientHeight };
  }, selector);
  const near = (a, b, text) => assert.ok(Math.abs(a - b) < 1.5, `${text}: ${a} / ${b}`);

  const opened = await click('.quiet-summary');
  near(opened.start.last, opened.before.last, 'the row below leaves from its old place');
  assert.ok(opened.end.last > opened.before.last + 40, 'and ends below the steps');
  near(opened.end.control, opened.before.control, 'the button stays under the pointer');
  assert.equal(opened.faded, 3, 'every revealed step fades in');
  assert.ok(opened.sameArrow, 'the arrow turns instead of being replaced');
  assert.equal(opened.left, 0);

  const detail = await click('details.quiet-step-open > summary');
  near(detail.end.control, detail.before.control, 'a native disclosure stays in place');
  assert.ok(detail.faded >= 1 && detail.count > detail.faded, 'its body fades in while later rows move');
  const closed = await click('details.quiet-step-open > summary');
  assert.ok(closed.count > 0, 'closing glides as well');
  const folded = await click('.quiet-summary');
  assert.ok(folded.count > 0 && folded.left === 0);
  assert.ok(folded.scroll <= folded.max + 1, 'the scroll position stays within the content');

  // Reading in the middle: a disclosure followed by a re-render during the glide must not move the page.
  await page.evaluate(() => { box.scrollTop = 40; });
  await page.evaluate(() => waitFrames(2));
  const rendered = await page.evaluate(async () => {
    const button = box.querySelector('.quiet-summary'), before = top_(button), scroll = box.scrollTop;
    button.click(); await waitFrames(3);
    viewport.begin('a'); viewport.end();
    await Promise.allSettled(moving().map(animation => animation.finished));
    return { before, after: top_(button), scroll, now: box.scrollTop };
  });
  near(rendered.after, rendered.before, 'a render during the glide keeps the place');
  near(rendered.now, rendered.scroll, 'and the scroll offset');

  const switched = await page.evaluate(async () => {
    box.scrollTop = box.scrollHeight;
    await waitFrames(2);
    box.querySelector('details.quiet-step-open > summary').click();
    await waitFrames(1);
    const active = moving().length;
    viewport.begin('b');
    viewport.end();
    await waitFrames(2);
    return { active, remaining: moving().length };
  });
  assert.ok(switched.active && !switched.remaining, 'switching sessions cancels the old animations');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await click('.quiet-summary')).count, 0, 'reduced motion switches at once');
  assert.deepEqual(errors, []);
  console.log('Disclosure motion passed');
} finally { await releaseBrowser(); }
