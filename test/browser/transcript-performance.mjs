import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
import { acquireBrowser } from './fox-fixture.mjs';
const { browser, releaseBrowser } = await acquireBrowser();
try {
  const page = await browser.newPage();
  await page.route('http://fox.test/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="/ui/index.css"><div id="messages" class="messages"></div><script src="/vendor/marked.js"></script><script src="/vendor/purify.js"></script>' });
    const body = await readPublicAsset(pathname);
    const contentType = pathname.endsWith('.css') ? 'text/css' : pathname.endsWith('.svg') ? 'image/svg+xml' : 'text/javascript';
    await route.fulfill({ contentType, body });
  });
  await page.goto('http://fox.test/');
  const switches = await page.evaluate(async () => {
    const { createTranscriptRenderer, clearTranscript } = await import('/features/conversation/transcript-renderer.js');
    const draw = createTranscriptRenderer(), box = document.createElement('div');
    const messages = [
      { role: 'tool', toolCallId: 'call', title: 'tool', output: 'result' },
      { role: 'assistant', messageId: 'answer', text: '# Section\n\n' + 'section '.repeat(100) },
    ];
    const show = owner => {
      draw(box, messages, 0, { owner, quiet: 'fold' });
      return [box.querySelector('.quiet-summary').getAttribute('aria-expanded'), ...Array.from(box.querySelectorAll('details'), d => d.open)];
    };
    const toggle = () => {
      box.querySelector('.quiet-summary').click();
      for (const d of box.querySelectorAll('details')) d.open = !d.open;
    };
    show('a:1');
    toggle();
    clearTranscript(box);
    const other = show('a:2');
    messages.unshift({ role: 'user', text: 'earlier history' });
    const restored = show('a:1');
    toggle();
    show('a:2');
    return [other, restored, show('a:1')];
  });
  assert.deepEqual(switches, [['false', false, false], ['true', true, true], ['false', false, false]]);
  const runs = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const draw = createTranscriptRenderer(), box = document.createElement('div');
    const messages = [
      { role: 'user', text: 'one' }, { role: 'user', text: 'two' },
      { role: 'tool', toolCallId: 'step', title: 'tool' }, { role: 'user', text: 'three' },
      { role: 'assistant', messageId: 'reply', text: 'reply' }, { role: 'user', text: 'four' },
    ];
    const users = quiet => {
      draw(box, messages, 0, { owner: 'runs', quiet });
      return [...box.querySelectorAll('.message.user .message-bubble')].map(node => node.textContent);
    };
    const shown = [users(false), users('hide'), users('fold')];
    messages.push({ role: 'user', text: 'five' });
    shown.push(users('hide'));
    return { shown, stored: messages.length, order: [...box.children].map(node => node.className.split(' ').slice(0, 2).join(' ')) };
  });
  assert.deepEqual(runs, {
    shown: [['one\ntwo', 'three', 'four'], ['one\ntwo\nthree', 'four'], ['one\ntwo', 'three', 'four'], ['one\ntwo\nthree', 'four\nfive']],
    stored: 7, order: ['message user', 'tool-card output-detail', 'message assistant', 'message user'],
  }, 'back-to-back user messages join the first until something visible separates them');
  const typing = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const draw = createTranscriptRenderer(), box = document.createElement('div');
    document.body.append(box);
    const messages = [{ role: 'user', text: 'one' }, { role: 'tool', toolCallId: 'step', title: 'tool' }, { role: 'user', text: 'two' }];
    const untyped = () => [...CSS.highlights.get('untyped') ?? []].map(range => {
      const live = document.createRange(); live.setStart(range.startContainer, range.startOffset); live.setEnd(range.endContainer, range.endOffset);
      return live.toString();
    });
    const step = quiet => { draw(box, messages, 0, { owner: 'typing', quiet }); return untyped(); };
    const seen = [step(false), step('hide')];
    messages.push({ role: 'user', text: 'three four' });
    seen.push(step('hide'));
    const text = box.querySelector('.message-bubble').textContent;
    const lengths = [];
    const until = performance.now() + 2000;
    while (untyped().length && performance.now() < until) {
      await new Promise(requestAnimationFrame);
      lengths.push(untyped()[0]?.length ?? 0);
    }
    messages.unshift({ role: 'user', text: 'zero' });
    seen.push(step('hide'));
    box.remove();
    return { seen, text, falling: lengths.every((value, index) => !index || value <= lengths[index - 1]), steps: new Set(lengths).size, left: lengths.at(-1) };
  });
  assert.deepEqual(typing.seen, [[], [], ['\nthree four'], []], 'only a newly sent message is typed in, not a display change or loaded history');
  assert.equal(typing.text, 'one\ntwo\nthree four', 'the full text is in the DOM from the start');
  assert.ok(typing.falling && typing.steps > 3 && typing.left === 0, `typing reveals the text step by step: ${JSON.stringify(typing)}`);
  const revision = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const { attachmentToken } = await import('/shared/contracts/attachment.js');
    const box = document.createElement('div'), draw = createTranscriptRenderer();
    box.className = 'messages';
    document.body.append(box);
    const user = text => ({ role: 'user', text });
    const old = '小数点去掉，连成1条好了；右侧和%稍微再留一点点空';
    const next = old + '，即 条缩短来留';
    const messages = [user('保留这条'), user(attachmentToken('/a.png', 'image.png') + old)];
    draw(box, messages, 0);
    messages.push(user(attachmentToken('/b.png', 'image.png') + next));
    draw(box, messages, 0);
    const outgoing = box.querySelector('.revision-out'), incoming = box.querySelector('.revision-in');
    const before = [outgoing.lastElementChild, incoming, incoming.previousElementSibling].map(el => getComputedStyle(el).visibility);
    const fade = outgoing.getAnimations()[0];
    fade.pause();
    fade.currentTime = fade.effect.getTiming().duration / 2;
    const opacity = Number(getComputedStyle(outgoing).opacity);
    fade.finish();
    await new Promise(resolve => fade.addEventListener('finish', resolve, { once: true }));
    const range = [...CSS.highlights.get('untyped')][0];
    const typing = incoming.contains(range?.startContainer) && !outgoing.isConnected;
    const finalText = box.querySelector('.message-bubble').textContent;
    draw(box, messages, 0, { owner: 'reopened' });
    const restored = box.querySelector('.message-bubble').textContent === finalText
      && !box.querySelector('.revision-out') && !CSS.highlights.get('untyped').size;
    const path = box.querySelector('.prompt-file').dataset.path;
    box.remove();
    return { before, opacity, typing, finalText, restored, path, stored: messages.length };
  });
  assert.deepEqual(revision.before, ['visible', 'hidden', 'visible']);
  assert.ok(revision.opacity > 0 && revision.opacity < 1);
  assert.ok(revision.typing && revision.restored);
  assert.equal(revision.finalText, '保留这条\n图片小数点去掉，连成1条好了；右侧和%稍微再留一点点空，即 条缩短来留');
  assert.equal(revision.path, '/b.png');
  assert.equal(revision.stored, 3);
  const hiddenSteps = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const { attachmentToken } = await import('/shared/contracts/attachment.js');
    const run = quiet => {
      const box = document.createElement('div'), draw = createTranscriptRenderer();
      box.className = 'messages';
      document.body.append(box);
      const text = model => attachmentToken('/a.png', 'image.png') + `命令过多过快时，右侧的命令会一闪而过；你可以用本地cli里的${model}模型测`;
      const messages = [{ role: 'user', text: text('潘毅') }, { role: 'tool', toolCallId: 'x', title: 'ls', status: 'completed' }];
      draw(box, messages, 0, { quiet });
      messages.push({ role: 'user', text: text('便宜') });
      draw(box, messages, 0, { quiet });
      const result = { fading: !!box.querySelector('.revision-out'), parts: box.querySelectorAll('.message-bubble:not(.revision-out) .user-part').length };
      box.remove();
      return result;
    };
    return { hide: run('hide'), shown: run(false) };
  });
  assert.deepEqual(hiddenSteps, { hide: { fading: true, parts: 1 }, shown: { fading: false, parts: 2 } }, 'an edit is recognized across hidden steps only');
  const drift = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const { createTranscriptViewport } = await import('/features/conversation/transcript-viewport.js');
    const box = document.createElement('div');
    box.className = 'messages';
    box.style.cssText = 'display:block;position:fixed;inset:0 auto auto 0;width:500px;height:200px;overflow:auto';
    document.body.append(box);
    const draw = createTranscriptRenderer(), viewport = createTranscriptViewport(box);
    const later = [{ role: 'user', historyKey: 'late', text: 'late' }, { role: 'assistant', messageId: 'long', text: 'line\n\n'.repeat(60) }];
    const show = messages => { viewport.begin('drift'); draw(box, messages, 0, { owner: 'drift' }); viewport.end(); };
    show(later);
    box.scrollTop = 5;
    box.dispatchEvent(new Event('scroll'));
    const reply = () => box.querySelector('.message.assistant').getBoundingClientRect().top;
    const before = reply();
    show([{ role: 'user', historyKey: 'early', text: 'early\nearlier' }, ...later]);
    const moved = Math.abs(reply() - before), users = box.querySelectorAll('.message.user').length;
    box.remove();
    return { moved, users };
  });
  assert.equal(drift.users, 1);
  assert.ok(drift.moved < 2, `loading history that joins the row being read must not move it: ${drift.moved}px`);
  const links = await page.evaluate(async () => {
    const { renderMarkdown } = await import('/ui/markdown.js');
    const output = document.createElement('div');
    output.innerHTML = renderMarkdown('访问 https://example.com/指南，继续。 www.example.com！ user@example.com。 [详情](https://example.com/甲，乙) https://example.com/ａｂ。');
    return {
      text: output.textContent.trim(),
      urls: [...output.querySelectorAll('a')].map(link => decodeURI(link.getAttribute('href'))),
    };
  });
  assert.equal(links.text, '访问 https://example.com/指南，继续。 www.example.com！ user@example.com。 详情 https://example.com/ａｂ。');
  assert.deepEqual(links.urls, [
    'https://example.com/指南',
    'http://www.example.com/',
    'mailto:user@example.com',
    'https://example.com/甲，乙',
    'https://example.com/ａｂ',
  ]);
  const result = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const render = createTranscriptRenderer(), box = document.querySelector('#messages');
    let parses = 0;
    const parse = marked.parse;
    globalThis.marked = { ...marked, parse: (...args) => { parses++; return parse(...args); } };
    const messages = Array.from({ length: 100 }, (_, i) => ({ role: 'assistant', text: 'message ' + i, final: true }));
    messages.push({ role: 'tool', title: 'command', output: 'first', status: 'in_progress' });
    render(box, messages, 0);
    const stable = box.firstChild, tool = box.lastChild;
    tool.open = true;
    const initialParses = parses;
    for (let i = 0; i < 100; i++) { messages.at(-1).output += 'x'; render(box, messages, 0); }
    const extraParses = parses - initialParses;
    const retained = stable === box.firstChild, open = box.lastChild.open;
    messages.push({ role: 'assistant', text: 'stream' });
    render(box, messages, 0, { busy: true, pending: '<div>waiting</div>' });
    const activity = (label, detail) => `<div data-live-status="receiving" aria-label="${label}"><span class="reply-activity-label">${label}</span><span class="receiving-text">${detail}</span><i class="reply-activity-dot"></i></div>`;
    render(box, messages, 0, {busy:true,pending:activity('正在回复','first')});
    const live = box.lastChild, dot = live.lastChild;
    for(let i=0;i<100;i++) render(box,messages,0,{busy:true,pending:activity('正在回复','tail '+i)});
    const liveStable = box.lastChild === live && live.lastChild === dot && live.textContent.includes('tail 99');
    render(box, messages, 0);
    const liveRemoved = !live.isConnected;
    render(box, messages, 50);
    render(box, messages, 0);
    const restored = box.children.length === messages.length && box.firstChild.textContent.includes('message 0');
    render(box, [{ role: 'user', text: 'new session' }], 0);
    return { initialParses, extraParses, retained, open, restored, liveStable, liveRemoved, switched: box.children.length === 1 && box.textContent.includes('new session') };
  });
  assert.deepEqual(result, { initialParses: 100, extraParses: 0, retained: true, open: true, restored: true, liveStable: true, liveRemoved:true, switched: true });
  const layouts = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const previous = document.querySelector('#messages');
    const box = previous.cloneNode(false);
    previous.replaceWith(box);
    const render = createTranscriptRenderer();
    const messages = [
      { role: 'tool', title: 'Bash', status: 'completed' },
      { role: 'thought', text: '思考内容' },
      { role: 'tool', title: 'Bash', status: 'completed' },
    ];
    const measure = row => {
      const icon = row.querySelector('.lucide').getBoundingClientRect();
      const label = row.querySelector('.disclosure-label').getBoundingClientRect();
      return { iconX: icon.x + icon.width / 2, textX: label.x,
        centerDelta: Math.abs(icon.y + icon.height / 2 - label.y - label.height / 2) };
    };
    render(box, messages, 0, { quiet: true });
    box.querySelector('.quiet-summary').click();
    box.querySelector('.tool-card').open = true;
    // A global font calibration must not move these disclosure arrows off the row center.
    document.documentElement.style.setProperty('--icon-cjk-offset', '0.25em');
    return ['small', 'medium', 'large'].map(size => {
      document.documentElement.dataset.fontSize = size;
      return {
        group: measure(box.querySelector('.quiet-summary')),
        steps: [...box.querySelectorAll('details > summary')].map(measure),
      };
    });
  });
  for (const { group, steps } of layouts) {
    assert.equal(steps.length, 3);
    for (const step of steps) {
      assert.ok(step.centerDelta < 0.5, JSON.stringify(step));
      assert.ok(Math.abs(step.iconX - steps[0].iconX) < 0.5);
      assert.ok(Math.abs(step.textX - steps[0].textX) < 0.5);
    }
    assert.ok(group.centerDelta < 0.5, JSON.stringify(group));
    assert.ok(Math.abs((group.textX - group.iconX) - (steps[0].textX - steps[0].iconX)) < 0.5);
  }
  const quietRun = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const box = document.createElement('div');
    box.className = 'messages';
    document.body.append(box);
    const render = createTranscriptRenderer();
    const messages = [
      { role: 'user', text: '开始' },
      { role: 'tool', title: 'Bash', status: 'completed' },
      { role: 'thought', text: '思考内容' },
      { role: 'assistant', text: '回复' },
    ];
    const renderQuiet = () => render(box, messages, 0, { quiet: true, busy: true });
    renderQuiet();
    const summary = box.querySelector('.quiet-summary');
    const folded = summary.previousElementSibling.matches('.user')
      && summary.nextElementSibling.matches('.quiet-hidden')
      && box.lastElementChild.matches('.assistant')
      && getComputedStyle(box.lastElementChild).marginTop === '0px';
    summary.focus();
    summary.click();
    messages.at(-1).text += '续写';
    renderQuiet();
    const expanded = summary.isConnected && document.activeElement === summary
      && summary.getAttribute('aria-expanded') === 'true'
      && box.querySelectorAll('.quiet-step-open').length === 2
      && box.lastElementChild.textContent.includes('回复续写')
      && getComputedStyle(box.lastElementChild).marginTop === '6px';
    summary.click();
    const collapsed = box.querySelectorAll('.quiet-hidden').length === 2;
    // Hiding drops finished and running steps with no summary left, even for a run the user had expanded.
    summary.click();
    const shown = () => [...box.children].filter(node => node.getClientRects().length).map(node => node.className.includes('user') ? 'user' : node.className.includes('assistant') ? 'assistant' : 'step').join();
    render(box, messages, 0, { quiet: 'hide', busy: true });
    const hidden = shown();
    messages.push({ role: 'tool', title: 'Bash', status: 'in_progress' });
    render(box, messages, 0, { quiet: 'hide', busy: true });
    const running = shown();
    render(box, messages, 0, { quiet: false, busy: true });
    return { folded, expanded, collapsed, hidden, running, all: shown() };
  });
  assert.deepEqual(quietRun, { folded: true, expanded: true, collapsed: true, hidden: 'user,assistant', running: 'user,assistant', all: 'user,step,step,assistant,step' });
  const markerOffsets = await page.evaluate(async () => {
    const { renderTranscriptMessage } = await import('/features/conversation/transcript.js');
    const messages = document.querySelector('#messages');
    messages.innerHTML = renderTranscriptMessage({ role: 'user', text: '第一行\n第二行' }, 0);
    const marker = messages.querySelector('.user-marker .lucide');
    const text = messages.querySelector('.message-bubble');
    return ['small', 'medium', 'large'].map(size => {
      document.documentElement.dataset.fontSize = size;
      const { top, height } = marker.getBoundingClientRect();
      const firstLineCenter = text.getBoundingClientRect().top + parseFloat(getComputedStyle(text).lineHeight) / 2;
      return Math.abs(top + height / 2 - firstLineCenter);
    });
  });
  assert.ok(markerOffsets.every(offset => offset < 0.5), JSON.stringify(markerOffsets));
  // Force a streaming frame between pointer down and up, without timing races.
  await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const { createTranscriptViewport } = await import('/features/conversation/transcript-viewport.js');
    const box = document.createElement('div');
    box.id = 'stream-test';
    box.style.cssText = 'position:fixed;inset:0 auto auto 0;width:420px;height:180px;overflow:auto;z-index:1000;background:white';
    document.body.append(box);
    const render = createTranscriptRenderer(), viewport = createTranscriptViewport(box);
    const messages = [{ role: 'user', text: 'Earlier text. '.repeat(150) }];
    window.streamFrame = (role, text) => {
      viewport.begin('stream');
      if (role) messages[1] = { role, title: 'Command', status: 'in_progress', text, output: text };
      else {
        messages[1].text += '\nmore';
        messages[1].output += '\nmore';
      }
      render(box, messages, 0, { busy: true });
      viewport.end();
    };
  });
  for (const [role, text, target] of [
    ['assistant', '# Heading\n\n' + 'long section '.repeat(180), '.output-expand-hint'],
    ['assistant', '```js\n' + 'line\n'.repeat(50), '.output-expand-hint'],
    ['thought', 'reasoning '.repeat(240), 'summary'],
    ['tool', 'output\n'.repeat(60), 'summary'],
  ]) {
    await page.evaluate(([role, text]) => window.streamFrame(role, text), [role, text]);
    const trigger = page.locator('#stream-test ' + target).first();
    await trigger.hover();
    const header = page.locator('#stream-test summary').first();
    const before = (await header.boundingBox()).y;
    await page.mouse.down();
    await page.evaluate(() => window.streamFrame());
    await page.mouse.up();
    const detail = page.locator('#stream-test details').first();
    assert.ok(await detail.evaluate(node => node.open), role + ' opens across a streaming frame');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => window.streamFrame());
    assert.ok(Math.abs((await header.boundingBox()).y - before) < 2, role + ' expansion keeps the title in place');
    assert.ok(await detail.evaluate(node => node.open && node.textContent.includes('more')));
    await header.focus();
    await page.evaluate(() => window.streamFrame());
    await page.keyboard.press('Enter');
    assert.equal(await detail.evaluate(node => node.open), false, role + ' keeps keyboard focus for closing');
  }
  // A reused transcript host must route clicks to its current renderer.
  assert.equal(await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const box = document.createElement('div');
    for (const id of ['old', 'new']) {
      createTranscriptRenderer()(box, [{ role: 'tool', id, title: id }], 0, { quiet: 'fold' });
    }
    box.querySelector('.quiet-summary').click();
    return box.querySelector('.quiet-summary').getAttribute('aria-expanded');
  }), 'true');
  const liveSteps = await page.evaluate(async () => {
    const { createTranscriptRenderer } = await import('/features/conversation/transcript-renderer.js');
    const box = document.createElement('div');
    document.body.append(box);
    const render = createTranscriptRenderer();
    const messages = [
      { role: 'thought', text: 'first step' },
      { role: 'tool', title: 'Running', status: 'in_progress', output: 'selected output' },
    ];
    const draw = () => render(box, messages, 0, { busy: true, quiet: 'fold' });
    draw();
    const more = box.querySelector('.quiet-more');
    more.click();
    const tool = box.querySelector('.tool-card');
    tool.querySelector('summary').click();
    const output = tool.querySelector('pre').firstChild;
    getSelection().setBaseAndExtent(output, 0, output, 8);
    Object.assign(messages[1], { title: 'Done', status: 'completed', input: 'args', output: 'selected output continued' });
    draw();
    const retained = more.isConnected && more.getAttribute('aria-expanded') === 'true' && tool.open;
    const selected = getSelection().toString();
    messages.push({ role: 'assistant', text: 'Final reply' });
    draw();
    return [retained, selected, tool.isConnected && tool.open, tool.querySelector('.tool-status').dataset.status,
      tool.querySelector('.tool-input').textContent, box.querySelector('.quiet-summary').getAttribute('aria-expanded')];
  });
  assert.deepEqual(liveSteps, [true, 'selected', true, 'completed', 'args', 'true']);
  console.log('PASS: 100 tool deltas cause zero historical Markdown parses; DOM identity, disclosure state, pending removal, earlier history and session switch preserved');
} finally { await releaseBrowser(); }
