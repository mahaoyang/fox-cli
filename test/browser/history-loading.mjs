import { readPublicAsset } from './fixture-files.mjs';
import assert from 'node:assert/strict';
import { acquireBrowser } from './fox-fixture.mjs';
const { browser, releaseBrowser } = await acquireBrowser();
try {
  const page = await browser.newPage();
  await page.route('http://fox.test/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<style>.quiet-hidden,.hidden{display:none}#messages{height:200px;overflow:auto}.scroll-to-bottom{visibility:hidden}.scroll-to-bottom.is-visible{visibility:visible}</style><button id="flow-toggle"></button><button id="storybook-toggle"></button><textarea id="prompt-input"></textarea><div class="chat-body"><div class="chat-transcript"><div id="messages"></div></div><div class="composer"><button id="scroll-to-bottom" class="scroll-to-bottom" type="button" aria-hidden="true" tabindex="-1">回到底部</button></div></div><span id="session-credits"></span><script src="/vendor/marked.js"></script><script src="/vendor/purify.js"></script>' });
    if (pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: { error: 'fixture' } });
    await route.fulfill({ contentType: 'text/javascript', body: await readPublicAsset(pathname) });
  });
  await page.goto('http://fox.test/');
  await page.evaluate(async () => {
    const { createConversationView } = await import('/features/conversation/conversation-view.js');
    window.item = { id: 'profile', sessionId: 'old', provider: 'kiro' };
    window.state = { messages: [], busy: false };
    window.panelUpdates = [];
    function syncConversationExtensions(key, messages) {
      if (key === 'profile:broken-panel') throw new Error('fixture panel failed');
      panelUpdates.push([key, messages.at(-1)?.text]);
    }
    window.mode = false;
    window.older = [];
    window.view = createConversationView({ state, quiet: () => window.mode,
      hasEarlierHistory: () => older.length > 0,
      async loadEarlierHistory() {
        state.messages = older.splice(-64).concat(state.messages);
        return true;
      }, syncConversationExtensions, selected: () => item, renderQueue() {}, isCompacting: () => false, compactElapsed: () => '', aiMarker: () => '', icon: () => '', esc: text => text });
    view.renderMessages();
    window.oldFinish = view.showHistoryLoading();
  });
  await page.evaluate(() => view.renderMessages());
  assert.equal(await page.locator('#messages .empty-chat').count(), 0, 'pending history is not shown as an empty conversation');
  assert.equal(await page.locator('#messages').getAttribute('aria-busy'), 'true');
  assert.equal(await page.locator('.history-loading').innerText(), '加载会话消息…');
  await page.evaluate(() => { item.sessionId = 'new'; state.messages = []; view.renderMessages(); });
  assert.equal(await page.locator('.history-loading').isVisible(), false, 'new session clears old restore indicator immediately');
  assert.equal(await page.locator('#messages').getAttribute('data-history-start'), '0');
  await page.evaluate(() => { window.newFinish = view.showHistoryLoading(); oldFinish(); });
  assert.equal(await page.locator('.history-loading').isVisible(), false, 'short loads do not flash the indicator');
  await page.waitForTimeout(350);
  assert.equal(await page.locator('.history-loading').isVisible(), true, 'old request completion cannot hide current request');
  await page.evaluate(() => newFinish());
  assert.equal(await page.locator('.history-loading').isVisible(), false);
  await page.evaluate(() => {
    state.messages = Array.from({ length: 500 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'old message ' + i }));
    view.renderMessages();
    const box = document.querySelector('#messages');
    box.scrollTop = 0; box.dispatchEvent(new Event('scroll'));
    if (box.getAttribute('aria-busy') !== 'true') throw Error('earlier load must be pending');
    item.sessionId = 'empty'; state.messages = []; view.renderMessages();
    box.dispatchEvent(new Event('scroll'));
  });
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.history-loading').isVisible(), false, 'stale earlier callback cannot revive indicator');
  assert.equal(await page.locator('#messages').getAttribute('data-history-start'), '0', 'empty transcript resets paging');
  assert.equal(await page.locator('#messages').getAttribute('aria-busy'), null);
  assert.ok((await page.locator('#messages').innerText()).includes('输入消息开始对话'));
  await page.evaluate(() => {
    item.sessionId = 'running'; state.busy = true;
    state.messages = Array.from({ length: 500 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'running message ' + i }));
    view.renderMessages();
    const box = document.querySelector('#messages');
    window.initialStart = Number(box.dataset.historyStart);
    if (box.scrollHeight - box.scrollTop - box.clientHeight > 1) throw Error('session must open at latest messages');
  });
  await page.waitForTimeout(300);
  assert.equal(Number(await page.locator('#messages').getAttribute('data-history-start')), await page.evaluate(() => initialStart), 'earlier messages are not loaded while reading the latest messages');
  assert.ok(await page.evaluate(() => { const box = document.querySelector('#messages'); return box.scrollHeight - box.scrollTop - box.clientHeight < 1; }), 'opening keeps the latest viewport');
  await page.evaluate(() => {
    const box = document.querySelector('#messages');
    box.scrollTop = 40;
    window.anchor = [...box.children].find(node => node.getBoundingClientRect().bottom > box.getBoundingClientRect().top);
    window.anchorTop = anchor.getBoundingClientRect().top;
    window.prependFrames = [];
    window.trackPrepend = true;
    function samplePrepend() {
      if (!trackPrepend) return;
      prependFrames.push(anchor.getBoundingClientRect().top - anchorTop);
      requestAnimationFrame(samplePrepend);
    }
    requestAnimationFrame(samplePrepend);
    box.dispatchEvent(new Event('scroll'));
  });
  await page.waitForFunction(() => Number(document.querySelector('#messages').dataset.historyStart) < initialStart);
  await page.waitForTimeout(100);
  assert.ok(await page.evaluate(() => Math.abs(anchor.getBoundingClientRect().top - anchorTop) < 1), 'prepending earlier messages preserves the exact visible anchor');
  assert.ok(await page.evaluate(() => { trackPrepend = false; return prependFrames.every(offset => Math.abs(offset) < 1); }), 'prepend has no intermediate frame jump');
  await page.evaluate(() => {
    window.frameOffsets = [];
    window.recordFrames = true;
    function sample() {
      if (!recordFrames) return;
      frameOffsets.push(anchor.getBoundingClientRect().top - anchorTop);
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
    // Array replacement and streaming must not reset a history reader to the bottom.
    state.messages = state.messages.map(message => ({ ...message }));
    state.messages.push({ role: 'assistant', text: 'streaming reply' });
    view.renderMessages();
  });
  await page.waitForTimeout(120);
  assert.ok(await page.evaluate(() => frameOffsets.every(offset => Math.abs(offset) < 1)), 'every rendered frame retains the history anchor during streaming and array replacement');
  await page.evaluate(() => {
    recordFrames = false;
    window.savedKey = anchor.dataset.messageKey;
    window.savedOffset = anchor.getBoundingClientRect().top;
    window.runningMessages = state.messages;
    item.sessionId = 'other'; state.messages = [{ role: 'user', text: 'other session' }]; view.renderMessages();
    item.sessionId = 'running'; state.messages = []; view.renderMessages();
    state.messages = runningMessages; view.renderMessages();
  });
  assert.ok(await page.evaluate(() => {
    const node = [...document.querySelector('#messages').children].find(node => node.dataset.messageKey === savedKey);
    window.restoredAnchor = node;
    return Math.abs(node.getBoundingClientRect().top - savedOffset) < 1;
  }), 'session restore retains message and pixel offset across an empty loading state');
  await page.evaluate(async () => {
    // Deliver initial ResizeObserver entries first so they cannot mask a missed resize.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = document.querySelector('#messages');
    box.firstElementChild.style.paddingTop = '150px';
  });
  await page.waitForTimeout(100);
  assert.ok(await page.evaluate(() => Math.abs(restoredAnchor.getBoundingClientRect().top - savedOffset) < 1), 'late content growth above the viewport preserves the reading anchor');
  await page.evaluate(() => {
    const box = document.querySelector('#messages');
    box.scrollTop = box.scrollHeight; box.dispatchEvent(new Event('scroll'));
    box.style.height = '140px';
  });
  await page.waitForTimeout(100);
  assert.ok(await page.evaluate(() => {
    const box = document.querySelector('#messages');
    return box.scrollHeight - box.scrollTop - box.clientHeight < 1;
  }), 'bottom follows viewport resize, including composer growth');
  await page.evaluate(() => {
    item.sessionId = 'continuous-stream';
    state.messages = Array.from({ length: 500 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 'history ' + i }));
    state.messages.push({ role: 'assistant', text: 'reply' });
    view.renderMessages();
    window.streamTimer = setInterval(() => {
      state.messages.at(-1).text += ' delta';
      view.scheduleMessageRender();
    }, 16);
    window.bottomOffsets = [];
    window.trackBottom = true;
    function sampleBottom() {
      if (!trackBottom) return;
      const box = document.querySelector('#messages');
      bottomOffsets.push(box.scrollHeight - box.scrollTop - box.clientHeight);
      requestAnimationFrame(sampleBottom);
    }
    requestAnimationFrame(sampleBottom);
  });
  await page.waitForTimeout(400);
  assert.ok(await page.evaluate(() => {
    clearInterval(streamTimer); trackBottom = false;
    return bottomOffsets.length > 1 && bottomOffsets.every(offset => Math.abs(offset) < 1);
  }), 'continuous streaming causes no painted viewport jump');
  assert.ok(Number(await page.locator('#messages').getAttribute('data-history-start')) > 0, 'streaming at the bottom does not page through the whole history');
  assert.ok(!(await page.locator('#messages').innerText()).includes('history 0 '), 'earliest history stays unloaded until the reader scrolls up');
  assert.equal(await page.locator('#scroll-to-bottom').isVisible(), false, 'scroll-to-bottom stays hidden at the bottom');
  await page.evaluate(() => {
    const box = document.querySelector('#messages');
    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll'));
  });
  assert.equal(await page.locator('#scroll-to-bottom').isVisible(), true, 'scroll-to-bottom appears when scrolled up');
  await page.locator('#scroll-to-bottom').click();
  assert.equal(await page.locator('#scroll-to-bottom').isVisible(), false, 'clicking scroll-to-bottom hides it immediately');
  assert.ok(await page.evaluate(() => {
    const box = document.querySelector('#messages');
    return box.scrollHeight - box.scrollTop - box.clientHeight < 1;
  }), 'clicking scroll-to-bottom returns to the bottom');
  await page.evaluate(() => {
    const box = document.querySelector('#messages');
    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll'));
  });
  assert.equal(await page.locator('#scroll-to-bottom').isVisible(), true);
  await page.evaluate(() => { item.sessionId = 'empty-after-scroll'; state.messages = []; view.renderMessages(); });
  assert.equal(await page.locator('#scroll-to-bottom').isVisible(), false, 'switching to an empty session hides scroll-to-bottom');
  assert.ok(await page.evaluate(() => {
    const box = document.querySelector('#messages');
    item.sessionId = 'continuous-stream';
    state.messages = Array.from({ length: 50 }, (_, i) => ({ role: 'assistant', messageId: 'new-' + i, text: 'latest ' + i }));
    view.renderMessages();
    return box.scrollHeight - box.scrollTop - box.clientHeight < 1;
  }), 'a saved anchor outside the loaded page falls back to the latest message');
  await page.evaluate(() => {
    item.sessionId = 'before-switch';
    state.messages = [{ role: 'user', text: 'old' }];
    view.renderMessages();
    view.renderMessages();
    item.sessionId = 'after-switch';
    state.messages = [{ role: 'user', text: 'new' }];
  });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => panelUpdates.at(-1)), ['profile:before-switch', 'old'], 'delayed panel update cannot send new messages to the old session');
  await page.evaluate(() => {
    item.sessionId = 'broken-panel';
    state.messages = [{ role: 'user', text: 'core remains available' }];
    view.renderMessages();
  });
  assert.equal(await page.locator('#messages .message-bubble').innerText(), 'core remains available', 'a failed panel cannot interrupt transcript rendering');
  const changes = await page.evaluate(async () => {
    state.busy = false;
    const box = document.querySelector('#messages');
    const rows = spacing => Array.from({ length: 240 }, (_, i) => (i + 1) % spacing
      ? { role: 'tool', toolCallId: 'step-' + i, title: 'tool', status: 'completed' }
      : { role: 'assistant', messageId: 'reply-' + i, text: 'reply ' + i });
    const bottomGap = () => box.scrollHeight - box.clientHeight - box.scrollTop;
    const switchMode = async mode => { window.mode = mode; await view.changeQuietMode(); };
    const results = [];
    for (const from of [false, 'fold', 'hide']) {
      for (const to of [false, 'fold', 'hide']) {
        if (from === to) continue;
        window.mode = from;
        item.sessionId = 'bottom-' + from + to;
        window.older = rows(10);
        state.messages = older.splice(-64);
        view.renderMessages();
        await switchMode(to);
        const bottom = bottomGap(), height = box.scrollHeight;
        const filled = height > box.clientHeight && (to !== 'hide' || state.messages.length >= 140);
        window.older = [];
        item.sessionId = 'reading-' + from + to;
        window.mode = from;
        state.messages = rows(2);
        view.renderMessages();
        const anchor = [...box.children].find(node => node.dataset.messageKey?.includes('reply-219'));
        box.scrollTop += anchor.getBoundingClientRect().top - box.getBoundingClientRect().top + 2;
        box.dispatchEvent(new Event('scroll'));
        const top = anchor.getBoundingClientRect().top;
        await switchMode(to);
        const offset = anchor.getBoundingClientRect().top - top;
        const saved = state.messages;
        item.sessionId = 'away'; state.messages = []; view.renderMessages();
        item.sessionId = 'reading-' + from + to; state.messages = saved; view.renderMessages();
        const restored = [...box.children].find(node => node.dataset.messageKey?.includes('reply-219'));
        results.push({ from, to, bottom, filled, offset, restored: restored?.getBoundingClientRect().top - top });
      }
    }
    return results;
  });
  assert.equal(changes.length, 6);
  for (const change of changes) {
    assert.ok(change.filled && Math.abs(change.bottom) < 1 && Math.abs(change.offset) < 1 && Math.abs(change.restored) < 1, JSON.stringify(change));
  }
  const interrupted = await page.evaluate(async () => {
    const box = document.querySelector('#messages');
    const frame = () => new Promise(requestAnimationFrame);
    const read = () => { box.scrollTop = 350; box.dispatchEvent(new Event('scroll')); };
    window.mode = false;
    item.sessionId = 'return-one';
    state.messages = Array.from({ length: 60 }, (_, i) => ({ role: 'assistant', text: 'earlier ' + i }));
    view.renderMessages();
    read();
    state.messages.push({ role: 'user', text: 'background queue' });
    view.renderMessages();
    await frame();
    const background = box.scrollTop;
    view.queueTranscript.followSend();
    await frame();
    const moved = box.scrollTop;
    read();
    await frame();
    view.renderMessages();
    const manual = box.scrollTop;
    view.queueTranscript.followSend();
    item.sessionId = 'return-two';
    state.messages = state.messages.slice();
    view.renderMessages();
    read();
    await new Promise(resolve => setTimeout(resolve, 420));
    const switched = box.scrollTop;
    item.sessionId = 'return-one';
    view.renderMessages();
    return { background, moved, manual, switched, gap: box.scrollHeight - box.clientHeight - box.scrollTop };
  });
  assert.ok(interrupted.moved > 350, 'scroll starts on the first frame');
  assert.equal(interrupted.background, 350, 'a background queue handoff never starts a return');
  assert.equal(interrupted.manual, 350, 'a manual scroll interrupts the return');
  assert.equal(interrupted.switched, 350, 'no old frame writes into the new session');
  assert.ok(Math.abs(interrupted.gap) <= 1, 'a halfway frame is never saved as a reading anchor');
  console.log('PASS browser: bounded history paging, no indicator flash, stable frames, session restore, delayed layout, scroll-to-bottom and stale callback isolation');
} finally { await releaseBrowser(); }
