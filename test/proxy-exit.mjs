import assert from 'node:assert/strict';
import { initProxy } from '../public/features/profiles/proxy.js';

const nodes = new Map();
globalThis.document = { createElement: () => ({}), querySelector(selector) {
  if (!nodes.has(selector)) nodes.set(selector, { dataset: {}, append(node) { this.flag = node; } });
  return nodes.get(selector);
} };
let item = { id: 'a', status: 'stopped', proxyConfigured: true, proxyEnabled: true };
let calls = 0, complete;
globalThis.fetch = () => {
  calls++;
  return new Promise(resolve => { complete = (ok = true) => resolve({ ok, json: async () => ok ? { ip: '1.2.3.4', location: 'Test', countryCode: 'US' } : { error: '查询失败' } }); });
};
const { refreshProxyExit } = initProxy({ selected: () => item, render() {} });
const exit = nodes.get('#proxy-exit');
const realNow = Date.now;
let now = 0;
Date.now = () => now;
try {
  const first = refreshProxyExit(item);
  await refreshProxyExit(item, true);
  assert.equal(calls, 1, 'manual refresh shares an in-flight lookup');
  complete(); await first;
  assert.equal(exit.flag.src, '/flags/us.svg');
  assert.equal(exit.flag.alt, 'US');
  now += 24 * 60 * 60 * 1000;
  await refreshProxyExit(item);
  assert.equal(calls, 1, 'successful results do not expire during renders');
  assert.equal(exit.dataset.status, 'available');

  const manual = refreshProxyExit(item, true);
  assert.equal(calls, 2);
  complete(false); await manual;
  await refreshProxyExit(item);
  assert.equal(calls, 2, 'failed lookups are throttled');
  now += 61000;
  item.status = 'running';
  const connectedRetry = refreshProxyExit(item);
  assert.equal(calls, 3, 'connected profiles retry failed geolocation after cooldown');
  complete(false); await connectedRetry;
  assert.equal(exit.dataset.status, 'available');
  assert.match(exit.textContent, /已连接/);
  item.status = 'stopped';
  now += 61000;
  const retry = refreshProxyExit(item);
  const finishPrevious = complete;
  assert.equal(calls, 4, 'disconnected profiles can retry after cooldown');
  item = { ...item, id: 'b' };
  const other = refreshProxyExit(item);
  const finishOther = complete;
  finishOther(false); await other;
  assert.equal(exit.dataset.status, 'unavailable');
  finishPrevious(); await retry;
  assert.equal(exit.dataset.status, 'unavailable', 'late results cannot overwrite another profile');
} finally {
  Date.now = realNow;
}
console.log('Proxy exit cache, request deduplication and connected status passed');
