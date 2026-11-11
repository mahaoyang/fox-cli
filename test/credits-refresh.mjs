import assert from 'node:assert/strict';
import { createCredits } from '../public/features/usage/credits.js';
import { acceptTaskActivity } from '../public/modules/session-activity.js';

let now = 100000, tick, requests = 0, fail = false;
const realNow = Date.now, realInterval = globalThis.setInterval, realFetch = globalThis.fetch;
Date.now = () => now;
globalThis.setInterval = callback => { tick = callback; };
const button = () => ({ innerHTML: 'cached balance', textContent: 'cached balance', title: 'cached title', dataset: {}, setAttribute() {}, removeAttribute() {}, hasChildNodes: () => true });
const visible = button();
globalThis.document = { createElement: button, querySelector: () => visible, querySelectorAll: () => [] };
globalThis.fetch = async () => {
  requests++;
  if (fail) throw new TypeError('offline');
  return { ok: true, json: async () => ({ usage: { provider: 'deepseek', balance_infos: [] } }) };
};
let item = { id: 'p', sessionId: 's', provider: 'deepseek', status: 'running' };
const activities = new Map();
const activityFor = key => { if (!activities.has(key)) activities.set(key, {}); return activities.get(key); };
try {
  const credits = createCredits({ state: { selected: 'p' }, selected: () => item, activityFor, focused: () => null, renderList() {}, renderAccountStats() {}, maybeAutoSwitch() {} });
  const flush = async () => { tick(); await new Promise(resolve => setImmediate(resolve)); };
  await flush(); assert.equal(requests, 0, 'idle session makes no request');
  const activity = activityFor('p:s');
  acceptTaskActivity(activity, { kind: 'prompt', status: 'succeeded' }, now);
  await flush(); assert.equal(requests, 1, 'recent dialogue triggers a refresh');
  now += 5000; await flush(); assert.equal(requests, 1, 'refreshes are spaced a minute apart');
  now += 60000; await flush(); assert.equal(requests, 1, 'expired dialogue does not refresh');
  activity.replyPending = true;
  fail = true;
  const previous = { ...visible };
  await flush(); assert.equal(requests, 2);
  assert.equal(visible.innerHTML, previous.innerHTML); assert.equal(visible.title, previous.title, 'automatic failure is silent');
  now += 5000; await flush(); assert.equal(requests, 2, 'failure does not retry immediately');
  now += 60000; await flush(); assert.equal(requests, 3, 'long running dialogue continues refreshing');
  item = { ...item, sessionId: 'other' };
  now += 60000; await flush(); assert.equal(requests, 3, 'another session does not inherit activity');
  fail = false;
  await credits.refreshCredits(true); assert.equal(requests, 4, 'manual refresh works while idle');
  const current = activityFor('p:other');
  for (let i = 0; i < 12; i++) {
    now += 5000;
    acceptTaskActivity(current, { kind: 'prompt', status: 'succeeded' }, now);
    await flush();
    assert.equal(requests, i === 11 ? 5 : 4, 'new dialogue does not postpone the minute deadline');
  }
  item = { ...item, provider: 'kiro' };
  current.replyPending = true;
  now += 60000;
  await flush(); assert.equal(requests, 5, 'Kiro skips automatic refresh even during active dialogue');
  await credits.refreshCredits(true); assert.equal(requests, 6, 'Kiro still supports manual refresh');
  item = { ...item, provider: 'codex' };
  now += 60000;
  await flush(); assert.equal(requests, 7, 'Codex continues automatic refresh during active dialogue');
  item = { ...item, provider: 'factory' };
  now += 60000;
  await flush(); assert.equal(requests, 7, 'Factory does not query unsupported account APIs');
  await credits.refreshCredits(true); assert.equal(requests, 7, 'Factory manual refresh is blocked');
  credits.renderCreditPlaceholder();
  assert.equal(visible.textContent, '额度未提供');
  assert.equal(visible.disabled, true);
  item = { ...item, provider: 'deepseek' };
  credits.renderCreditPlaceholder();
  assert.equal(visible.disabled, false, 'changing providers re-enables supported quota refresh');
  console.log('PASS: recent current-session dialogue, minute spacing, silent failures, session isolation, Kiro exclusion and manual refresh');
} finally {
  Date.now = realNow; globalThis.setInterval = realInterval; globalThis.fetch = realFetch;
}
