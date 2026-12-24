import assert from 'node:assert/strict';
import { startFox } from './fox-fixture.mjs';

const { browser, base, api, close } = await startFox();
let release;
try {
  const { instance } = await api('instances', { name: '导航竞态', simulation: true });
  const { instance: other } = await api('instances', { name: '迁移目标', simulation: true });
  const route = `instances/${instance.id}`;
  const a = await api(route + '/sessions', {});
  await api(route + '/prompt', { sessionId: a.sessionId, text: 'session A history' });
  const b = await api(route + '/sessions', {});
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await api(route + '/select-session', { sessionId: a.sessionId, connect: false });
  await page.addInitScript(() => {
    window.historyFrameSeen = false;
    function observe() {
      if (!document.querySelector('#messages [data-message-key]')) {
        requestAnimationFrame(observe);
        return;
      }
      window.historyFrameSeen = true;
    }
    requestAnimationFrame(observe);
  });
  let resumeStartup;
  const startupHistory = new Promise(resolve => { resumeStartup = resolve; });
  const startupConnected = page.waitForResponse(response => response.url().endsWith('/select-session') && response.request().postDataJSON()?.connect === true);
  let connectBeforeHistoryFrame = false;
  const holdStartup = async intercepted => {
    const request = intercepted.request().postDataJSON();
    if (request.sessionId === a.sessionId && request.connect === false) await startupHistory;
    if (request.sessionId === a.sessionId && request.connect === true) {
      connectBeforeHistoryFrame = !await page.evaluate(() => window.historyFrameSeen);
    }
    await intercepted.continue();
  };
  await page.route('**/select-session', holdStartup);
  let resumeState;
  const startupState = new Promise(resolve => { resumeState = resolve; });
  await page.route('**/api/state', async intercepted => {
    await startupState;
    await intercepted.continue();
  }, { times: 1 });
  await page.goto(base);
  assert.equal(await page.locator('#messages .empty-chat').count(), 0, 'initial markup waits for the saved session selection');
  resumeState();
  await page.locator('.history-loading').waitFor();
  assert.equal(await page.locator('#messages .empty-chat').count(), 0);
  resumeStartup();
  await startupConnected;
  assert.equal(connectBeforeHistoryFrame, false, 'the startup transcript reaches a frame before the CLI session connects');
  await page.unroute('**/select-session', holdStartup);
  await page.locator(`[data-tab-session="${b.sessionId}"]`).click();
  await page.locator('#messages .empty-chat').waitFor();
  let started;
  const pending = new Promise(resolve => { started = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  let offlineRequests = 0, cachedHistoryVersion;
  await page.route('**/select-session', async intercepted => {
    const request = intercepted.request().postDataJSON();
    if (request.sessionId === a.sessionId && request.connect === false && ++offlineRequests === 1) {
      cachedHistoryVersion = request.historyVersion;
      const response = await intercepted.fetch();
      const data = await response.json();
      data.events = [{ sessionId: a.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'OBSOLETE FIRST VISIT' } } }];
      started(); await hold;
      await intercepted.fulfill({ response, json: data });
    } else await intercepted.continue();
  });
  await page.locator(`[data-tab-session="${a.sessionId}"]`).click();
  await pending;
  assert.ok(cachedHistoryVersion, 'reopening validates the cached revision');
  assert.ok(await page.locator('#messages [data-message-key]').count(), 'cached messages show before validation completes');
  assert.equal(await page.locator('.history-loading').isVisible(), false);
  await page.locator(`[data-tab-session="${b.sessionId}"]`).click();
  await page.locator('#messages .empty-chat').waitFor();
  await page.locator(`[data-tab-session="${a.sessionId}"]`).click();
  await page.locator('#messages [data-message-key]').first().waitFor();
  assert.equal(offlineRequests, 2, 'returning to A starts a new restore despite an old pending request');
  await page.locator('.history-loading').waitFor({ state: 'hidden' });
  release();
  await page.waitForTimeout(300);
  assert.ok(!(await page.locator('#messages').innerText()).includes('OBSOLETE FIRST VISIT'));
  assert.ok(await page.locator('#messages [data-message-key]').count());
  let renameStarted;
  const renaming = new Promise(resolve => { renameStarted = resolve; });
  const renameHold = new Promise(resolve => { release = resolve; });
  await page.route('**/session-title', async intercepted => {
    renameStarted();
    await renameHold;
    await intercepted.fulfill({ status: 409, json: { error: 'OBSOLETE RENAME ERROR' } });
  });
  const originalTab = page.locator(`[data-tab-session="${a.sessionId}"]`);
  await originalTab.locator('.tab-label').dblclick();
  const nameInput = originalTab.getByRole('textbox', { name: '会话名称' });
  await nameInput.fill('旧页面的编辑');
  await nameInput.press('Enter');
  await renaming;
  await page.locator(`[data-tab-session="${b.sessionId}"]`).click();
  await page.locator('#messages .empty-chat').waitFor();
  await originalTab.click();
  await page.locator('#messages [data-message-key]').first().waitFor();
  const rejectedRename = page.waitForResponse(response => response.url().endsWith('/session-title'));
  release();
  await rejectedRename;
  await page.waitForTimeout(150);
  assert.ok(!(await page.locator('#toast').textContent()).includes('OBSOLETE RENAME ERROR'));
  let transferStarted;
  const transferring = new Promise(resolve => { transferStarted = resolve; });
  const transferHold = new Promise(resolve => { release = resolve; });
  await page.route('**/transfer', async intercepted => {
    transferStarted();
    await transferHold;
    await intercepted.fulfill({ status: 409, json: { error: 'OBSOLETE TRANSFER ERROR' } });
  });
  await page.locator('#account-select').click();
  await page.locator('#target-menu').getByRole('button', { name: '迁移目标' }).click();
  await transferring;
  await page.locator(`[data-tab-session="${b.sessionId}"]`).click();
  await originalTab.click();
  await page.locator('#messages [data-message-key]').first().waitFor();
  const rejectedTransfer = page.waitForResponse(response => response.url().endsWith('/transfer'));
  release();
  await rejectedTransfer;
  await page.waitForFunction(() => !document.querySelector('#account-select').classList.contains('is-switching'));
  assert.ok(!(await page.locator('#toast').textContent()).includes('OBSOLETE TRANSFER ERROR'));

  // Closing/reopening the creation dialog must not let the previous request
  // close the new dialog or activate a session the user left behind.
  let createStarted;
  const creating = new Promise(resolve => { createStarted = resolve; });
  const createHold = new Promise(resolve => { release = resolve; });
  await page.route('**/sessions', async intercepted => {
    const response = await intercepted.fetch();
    createStarted(); await createHold;
    await intercepted.fulfill({ response });
  });
  await page.locator('#session-tab-new').click();
  await page.locator('#session-create').click();
  await creating;
  await page.locator('#session-tab-new').click();
  release();
  await page.waitForFunction(() => !document.querySelector('#session-create').disabled);
  assert.equal(await page.locator('#session-modal').isVisible(), true);
  assert.equal(await page.locator('.session-tab.active').getAttribute('data-tab-session'), a.sessionId);
  await page.locator('#session-cancel').click();

  await page.locator(`#session-tabs [data-tab-session="${a.sessionId}"]`).click({ button: 'right' });
  await page.locator('#session-tab-menu [data-action=close]').click();
  await page.locator(`[data-tab-session="${a.sessionId}"]`).waitFor({ state: 'detached' });
  let resumeStarted;
  const resuming = new Promise(resolve => { resumeStarted = resolve; });
  const resumeHold = new Promise(resolve => { release = resolve; });
  await page.route('**/resume-session', async intercepted => {
    const response = await intercepted.fetch();
    resumeStarted(); await resumeHold;
    await intercepted.fulfill({ response });
  });
  await page.locator('#delete-chat').click();
  await page.locator(`[data-resume="${instance.id}:${a.sessionId}"]`).click();
  await resuming;
  await page.locator('#history-close').click();
  await page.locator(`[data-tab-session="${b.sessionId}"]`).click();
  await page.locator('#messages .empty-chat').waitFor();
  release();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.session-tab.active').getAttribute('data-tab-session'), b.sessionId, 'late archive restore cannot steal selection');
  await page.unroute('**/resume-session');
  await page.unroute('**/transfer');
  let successStarted;
  const successPending = new Promise(resolve => { successStarted = resolve; });
  const successHold = new Promise(resolve => { release = resolve; });
  await page.route('**/transfer', async intercepted => {
    successStarted();
    await successHold;
    await intercepted.continue();
  });
  await originalTab.click();
  await page.locator('#messages [data-message-key]').first().waitFor();
  await page.locator('#account-select').click();
  await page.locator('#target-menu').getByRole('button', { name: '迁移目标' }).click();
  await successPending;
  await page.locator(`[data-tab-session="${b.sessionId}"]`).click();
  await page.locator('#messages .empty-chat').waitFor();
  await page.locator('#current-model').focus();
  const completedTransfer = page.waitForResponse(response => response.url().endsWith('/transfer'));
  release();
  const handedOff = await completedTransfer;
  assert.ok(handedOff.ok(), 'the server completes the background handoff');
  assert.equal(handedOff.request().postDataJSON().mode, 'handoff');
  const target = await handedOff.json();
  await page.locator(`[data-tab-session="${target.sessionId}"]`).waitFor();
  assert.equal(await originalTab.count(), 0, 'the retained native session has no separate tab');
  assert.equal(await page.locator('.session-tab.active').getAttribute('data-tab-session'), b.sessionId);
  assert.ok(await page.locator('#current-model').evaluate(button => document.activeElement === button), 'background handoff keeps focus in the current view');
  const targetTab = page.locator(`[data-tab-session="${target.sessionId}"]`);
  const groupKey = await targetTab.getAttribute('data-key');
  assert.match(groupKey, /^handoff:/);
  await page.reload();
  await targetTab.waitFor();
  assert.equal(await originalTab.count(), 0, 'the background session remains hidden after reload');
  await targetTab.click();
  await page.locator('#account-select').click();
  await page.locator('#target-menu').getByRole('button', { name: /导航竞态/ }).click();
  await page.locator(`.session-tab.active[data-tab-session="${a.sessionId}"]`).waitFor();
  assert.equal(await targetTab.count(), 0, 'switching back hides the other native session');
  assert.equal(await originalTab.getAttribute('data-key'), groupKey, 'the logical tab keeps its identity');
  const adjacentId = await originalTab.evaluate(tab => (tab.previousElementSibling || tab.nextElementSibling).dataset.tabSession);
  await originalTab.click({ button: 'right' });
  await page.locator('#session-tab-menu [data-action=close]').click();
  await originalTab.waitFor({ state: 'detached' });
  assert.equal(await targetTab.count(), 0, 'closing the foreground tab does not revive a background tab');
  await page.locator(`.session-tab.active[data-tab-session="${adjacentId}"]`).waitFor();
  const otherRoute = `instances/${other.id}`;
  const separate = await api(otherRoute + '/sessions', {});
  await page.reload();
  await page.locator(`.session-tab.active[data-tab-session="${adjacentId}"]`).waitFor();
  await page.locator(`.session-tab[data-tab-session="${b.sessionId}"]`).click();
  await page.locator(`.session-tab.active[data-tab-session="${b.sessionId}"]`).waitFor();
  const separateTab = page.locator(`[data-tab-session="${separate.sessionId}"]`);
  await separateTab.waitFor();
  const replying = api(otherRoute + '/prompt', { sessionId: separate.sessionId, text: '另一个账户的回复' });
  await separateTab.locator('.tab-dot[data-state="running"]').waitFor({ state: 'visible' });
  await replying;
  const unreadDot = separateTab.locator('.tab-dot[data-state="unread"]');
  await unreadDot.waitFor({ state: 'visible' });
  assert.equal(await unreadDot.evaluate(dot => getComputedStyle(dot).animationName), 'none');
  assert.equal(await page.locator('.session-tab.active').getAttribute('data-tab-session'), b.sessionId, 'reply completion keeps the selected tab');
  await separateTab.click();
  await separateTab.locator('.tab-dot[data-state="idle"]').waitFor({ state: 'attached' });
  const tabOrder = () => page.locator('#session-tabs > .session-tab').evaluateAll(tabs => tabs.map(tab => tab.dataset.key));
  const beforeCopy = await tabOrder();
  await page.evaluate(() => {
    window.tabIO = [];
    for (const method of ['getItem', 'setItem', 'removeItem']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (key, ...rest) {
        if (key === 'fox:ui:tab-order') window.tabIO.push(method);
        return original.call(this, key, ...rest);
      };
    }
    window.firstTab = document.querySelector('#session-tabs > .session-tab');
  });
  await page.locator('#messages').getByText('另一个账户的回复', { exact: true }).first().selectText();
  await page.keyboard.press('Control+c');
  await page.locator(`.session-tab[data-tab-session="${b.sessionId}"]`).click();
  await page.locator(`.session-tab.active[data-tab-session="${b.sessionId}"]`).waitFor();
  assert.deepEqual(await tabOrder(), beforeCopy, 'copy and switching accounts keep tab positions');
  assert.deepEqual(await page.evaluate(() => window.tabIO), [], 'copy and selection perform no order I/O');
  assert.ok(await page.evaluate(() => window.firstTab === document.querySelector('#session-tabs > .session-tab')));
  // Restoring another account switches profiles and keeps the global history dialog open.
  await separateTab.click({ button: 'right' });
  const menu = page.locator('#session-tab-menu');
  const clear = await menu.locator('[data-action=clear]').boundingBox();
  const closeButton = menu.locator('[data-action=close]');
  const gap = (await closeButton.boundingBox()).y - clear.y - clear.height;
  assert.ok(gap >= 12);
  await menu.getByRole('separator').click();
  assert.ok(await closeButton.isVisible());
  await closeButton.click();
  await separateTab.waitFor({ state: 'detached' });
  const spare = await api(otherRoute + '/sessions', {});
  await api(otherRoute + '/archive-session', { sessionId: spare.sessionId });
  await page.locator('#delete-chat').click();
  const spareRow = page.locator(`.history-row[data-key="${other.id}:${spare.sessionId}"]`);
  await spareRow.waitFor();
  await page.evaluate(key => {
    window.keptRow = document.querySelector(`.history-row[data-key="${key}"]`);
    window.dialogHidden = false;
    const modal = document.querySelector('#history-modal');
    new MutationObserver(() => { if (modal.classList.contains('hidden')) window.dialogHidden = true; }).observe(modal, { attributes: true });
  }, `${other.id}:${spare.sessionId}`);
  const resume = page.locator(`[data-resume="${other.id}:${separate.sessionId}"]`);
  await resume.click();
  await page.locator(`.session-tab.active[data-tab-session="${separate.sessionId}"]`).waitFor();
  await resume.waitFor({ state: 'detached' });
  assert.ok(await page.locator('#history-modal').isVisible());
  assert.deepEqual(await page.evaluate(() => [window.dialogHidden, window.keptRow.isConnected]), [false, true], 'the dialog never closes and other rows are not redrawn');
  await page.locator(`[data-resume="${other.id}:${spare.sessionId}"]`).click();
  await page.locator(`.session-tab.active[data-tab-session="${spare.sessionId}"]`).waitFor();
  assert.ok(await page.locator('#history-modal').isVisible(), 'several sessions can be restored in a row');
  assert.deepEqual(errors, []);
  console.log('PASS browser: A → B → A stale responses and rename errors, reopened creation dialog and archive restore selection isolation');
} finally {
  release?.(); await close();
}
