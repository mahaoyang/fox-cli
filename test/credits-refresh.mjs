import assert from 'node:assert/strict';
import { createCredits } from '../public/components/account-usage/credits.js';
import { acceptTaskActivity } from '../public/core/session-activity.js';

let now = 100000, tick, requests = 0, fail = false;
const realNow = Date.now, realInterval = globalThis.setInterval, realFetch = globalThis.fetch;
Date.now = () => now;
globalThis.setInterval = callback => { tick = callback; };
const button = () => ({ innerHTML: 'cached balance', textContent: 'cached balance', title: 'cached title', dataset: {}, setAttribute() {}, removeAttribute() {}, hasChildNodes: () => true,
  append(...parts) { this.textContent += parts.map(part => typeof part === 'string' ? part : part.textContent).join(''); },
  replaceChildren() { this.textContent = ''; } });
const visible = button();
globalThis.document = { createElement: () => ({ ...button(), textContent: '' }), querySelector: () => visible, querySelectorAll: () => [] };
globalThis.fetch = async () => {
  requests++;
  if (fail) throw new TypeError('offline');
  return { ok: true, json: async () => ({ usage: { provider: 'deepseek', balance_infos: [] } }) };
};
let item = { id: 'p', sessionId: 's', provider: 'deepseek', status: 'running' };
let model;
const activities = new Map();
const activityFor = key => { if (!activities.has(key)) activities.set(key, {}); return activities.get(key); };
try {
  const credits = createCredits({ state: { selected: 'p' }, selected: () => item, currentModel: () => model, activityFor, focused: () => null, renderList() {}, renderAccountStats() {}, maybeAutoSwitch() {} });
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
  item = { ...item, provider: 'deepseek' };
  credits.renderCreditPlaceholder();
  assert.equal(visible.disabled, false, 'changing providers re-enables supported quota refresh');
  item = { ...item, provider: 'claude' };
  fail = true;
  now += 15 * 60000;
  await credits.refreshCredits(false, item, true);
  assert.equal(visible.dataset.stale, '', 'automatic Claude failure marks the old numbers');
  assert.match(visible.title, /^额度刷新失败\n无法连接本地服务/);
  fail = false;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ usage: { provider: 'claude', rateLimits: {} } }) });
  await credits.refreshCredits(true);
  assert.equal(visible.dataset.stale, undefined, 'a successful refresh clears the mark');
  const asked = requests;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return { ok: true, json: async () => ({ usage: { provider: 'claude', rateLimits: {} } }) }; };
  now += 14 * 60000;
  credits.acceptUsage(item, { provider: 'claude', rateLimits: { primary: { usedPercent: 6, windowDurationMins: 300 } } });
  now += 14 * 60000;
  await credits.refreshCredits(false, item, true);
  assert.equal(calls, 0, 'quota reported by a turn postpones the Claude query');
  now += 60000;
  await credits.refreshCredits(false, item, true);
  assert.equal(calls, 1, 'stale Claude quota is queried again');
  assert.equal(requests, asked);
  let failOldRead;
  globalThis.fetch = () => new Promise((_, reject) => { failOldRead = reject; });
  const oldRead = credits.refreshCredits(true);
  credits.acceptUsage(item, { provider: 'claude', rateLimits: { primary: { usedPercent: 8, windowDurationMins: 300 } } });
  failOldRead(new TypeError('offline'));
  await oldRead;
  assert.equal(visible.dataset.stale, undefined, 'a superseded request failure cannot mark fresh pushed quota stale');
  item = { ...item, provider: 'antigravity' };
  const usage = { provider: 'antigravity', groups: [
    { name: 'Gemini Models', buckets: [{ window: '5h', remainingFraction: 0.8, resetsAt: now + 2 * 3600000 }, { window: 'weekly', remainingFraction: 0.7, resetsAt: now + 6 * 86400000 }] },
    { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remainingFraction: 0.3 }, { window: '5h', remainingFraction: 0.4 }] },
  ] };
  let completeRefresh;
  globalThis.fetch = () => new Promise(resolve => { completeRefresh = resolve; });
  model = { value: 'gemini-3.1-pro' };
  const refresh = credits.refreshCredits(true);
  model = { value: 'gpt-oss-120b' };
  completeRefresh({ ok: true, json: async () => ({ usage }) });
  await refresh;
  assert.equal(visible.textContent, '5H40%周30%', 'refresh uses the model selected when it completes');
  assert.match(visible.title, /^剩余额度 · Claude and GPT models\n5 小时 40%\n每周 30%\n点击刷新$/);
  model = { value: 'gemini-3.1-pro' };
  credits.renderCreditPlaceholder();
  assert.equal(visible.textContent, '5H80%2h周70%6d', 'model changes use the existing quota snapshot');
  assert.match(visible.title, /\n5 小时 80%，.+ 重置，还有2小时\n每周 70%，.+ 重置，还有6天\n/);
  now += 46 * 60000;
  tick();
  assert.equal(visible.textContent, '5H80%74m周70%5d', 'the countdown keeps moving while idle');
  assert.match(visible.title, /还有1小时14分\n每周 70%，.+还有5天23小时14分/);
  now -= 46 * 60000;
  model = { value: 'unknown' };
  credits.renderCreditPlaceholder();
  assert.equal(visible.textContent, '额度 —');
  console.log('PASS: recent current-session dialogue, minute spacing, silent failures, session isolation, Kiro exclusion and manual refresh');
} finally {
  Date.now = realNow; globalThis.setInterval = realInterval; globalThis.fetch = realFetch;
}
