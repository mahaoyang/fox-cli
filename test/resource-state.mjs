import assert from 'node:assert/strict';
import { createResourceState } from '../public/core/resource-state.js';
const values = new Map();
globalThis.localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => { values.set(key, value); Object.defineProperty(localStorage, key, { value, configurable: true, enumerable: true }); },
  removeItem: key => { values.delete(key); delete localStorage[key]; },
};
globalThis.window = { addEventListener() {} };
let profiles = [{ id: 'p', conversations: [{ sessionId: 's', workState: { draft: 'server', threshold: 82 } }, { sessionId: 't' }] }];
const requests = [], errors = [];
let fail = false, hold;
globalThis.fetch = async (url, options) => {
  requests.push({ url, ...JSON.parse(options.body) });
  if (hold) await hold;
  return { ok: !fail, status: fail ? 500 : 200 };
};
const resources = createResourceState({ instances: () => profiles, report: e => errors.push(e) });
resources.hydrate();
resources.set('p:s', { threshold: 90 });
resources.set('p:s', { autoCompact: false });
await resources.flush();
assert.deepEqual(requests.at(-1).value, { threshold: 90, autoCompact: false });
assert.equal(resources.get('p:t').autoCompact, undefined);
fail = true;
resources.set('p:s', { draft: 'retry' });
await resources.flush();
assert.equal(errors.length, 1);
fail = false;
await resources.flush();
assert.equal(requests.at(-1).value.draft, 'retry');
resources.set('p:t', { draft: 'delete pending' });
resources.remove('p', 't');
const before = requests.length;
await resources.flush();
assert.equal(requests.length, before, 'deleted resources cannot leave pending writes');
profiles[0].conversations[0].workState = { draft: 'another browser' };
resources.hydrate();
assert.equal(resources.get('p:s').draft, 'another browser');
console.log('PASS: resource isolation, authoritative server data, legacy migration, orphan removal, partial updates, retry and deletion');

// Reconnect locks defer writes without reporting failure, then retry automatically.
let attempts = 0;
globalThis.fetch = async () => {
  attempts++;
  return attempts === 1 ? { ok: false, status: 409 } : { ok: true, status: 200 };
};
resources.set('p:s', { draft: 'during reconnect' });
assert.equal(await resources.flush(), false);
assert.equal(errors.length, 1, 'temporary lock does not add a failure notice');
resources.set('p:s', { draft: 'latest edit' });
await new Promise(resolve => setTimeout(resolve, 650));
assert.equal(attempts, 2, 'retry happens without another user action');
assert.equal(resources.get('p:s').draft, 'latest edit');
assert.equal(await resources.flush(), true);

// A failed write plus a concurrent append must retry both new rows.
let release;
globalThis.fetch = () => new Promise(resolve => { release = resolve; });
const first = { id: 'a', text: 'first' }, second = { id: 'b', text: 'second' };
resources.set('p:s', { queue: [first] });
const saving = resources.flush();
await Promise.resolve();
resources.set('p:s', { queue: [first, second] });
release({ ok: false, status: 409 });
await saving;
resources.accept('p:s', { queue: [] });
assert.deepEqual(resources.get('p:s').queue, [first, second]);
globalThis.fetch = async () => ({ ok: true });
await resources.flush();

// A slow PATCH fences only its conversation. Global flush still joins active requests.
{
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  globalThis.fetch = async (_, request) => {
    const { sessionId, value } = JSON.parse(request.body);
    if (sessionId === 'slow') { started.resolve(); await gate.promise; }
    return { ok: true, json: async () => ({ workState: value }) };
  };
  resources.set('p:slow', { draft: 'saving' });
  const slow = resources.flush('p:slow');
  await started.promise;
  resources.set('p:fast', { draft: 'independent' });
  assert.equal(await resources.flush('p:fast'), true);
  gate.resolve();
  assert.equal(await slow, true);
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  resources.set('p:fast', { draft: 'missing' });
  assert.equal(await resources.flush('p:fast'), false);
  assert.match(errors.at(-1), /404/);
  resources.remove('p', 'fast');
  assert.equal(await resources.flush(), true);
}
{
  const original = { id: 'long', text: '中'.repeat(170000) };
  resources.accept('p:long', { queue: [original] });
  resources.set('p:long', { queue: [original, second] });
  let bytes;
  globalThis.fetch = async (_, { body }) => { bytes = Buffer.byteLength(body); return { ok: true }; };
  assert.equal(await resources.flush('p:long'), true);
  assert.ok(bytes < 300);
}
{
  const profiles = [{ id: 'p', conversations: ['a', 'b'].map(sessionId => ({ sessionId, handoffGroup: 'linked' })) }];
  const state = createResourceState({ instances: () => profiles, report: () => {} });
  state.hydrate();
  const calls = [];
  globalThis.fetch = async (_, { body }) => {
    calls.push(JSON.parse(body).sessionId);
    await new Promise(resolve => setImmediate(resolve));
    return { ok: true };
  };
  state.set('p:a', { draft: 'first' });
  state.set('p:b', { draft: 'second' });
  assert.equal(await state.flush('p:b'), true);
  assert.deepEqual(calls, ['a', 'b']);
}
{
  const state = createResourceState({ instances: () => [], report: () => {} });
  const calls = [];
  globalThis.fetch = async (_, { method, body }) => {
    calls.push(method || 'GET');
    if (calls.length === 1) throw new DOMException('Timed out', 'TimeoutError');
    if (!body) return { ok: true, json: async () => ({ workState: { queueConsumed: ['a'], revision: 2 } }) };
    assert.deepEqual(JSON.parse(body).value.queueDelta.changes, [second]);
    return { ok: true };
  };
  state.set('p:s', { queue: [first] });
  assert.equal(await state.flush('p:s'), false);
  state.set('p:s', { queue: [first, second] });
  assert.equal(await state.flush('p:s'), true);
  assert.deepEqual(calls, ['PATCH', 'GET', 'PATCH']);
}
console.log('PASS: per-session saves, linked drafts, 404, compact deltas and timeout reconciliation');
