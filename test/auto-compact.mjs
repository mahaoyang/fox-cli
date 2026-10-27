import { extensions } from '../public/modules/providers.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('let compacting ='), source.indexOf('async function compactSession('));
const storage = new Map([['fox-auto-compact','true']]);
const elements = new Map();
let count = 0;
const context = vm.createContext({
  resources: { get: key => storage.get(key) || { autoCompact: true }, set: (key, patch) => storage.set(key, { ...(storage.get(key) || {}), ...patch }) },
  localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) },
  $: k => { if (!elements.has(k)) elements.set(k, {}); return elements.get(k); },
  selected: () => ({ id: 'profile', sessionId: 'session', status: 'running' }),
  state: { selected: 'profile', busy: false, contextUsage: 90, initialized: { agentCapabilities: { _meta: { kiro: { extensionMethods: ['_kiro/session/compact'] } } } } },
  requestCompression: async () => { count++; vm.runInContext('lockCompression(compressionKey())', context); }
});
context.supports = feature => extensions(context.state.initialized).includes(feature === 'compact' ? '_kiro/session/compact' : '_kiro/session/context');
vm.runInContext(code, context);
vm.runInContext('autoCompactEnabled = true', context);
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 1);
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 1, 'unchanged high usage must not compact twice');
vm.runInContext('observeCompressionUsage(90)', context);
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 1);
// The latch is owned by the session repository rather than a page-local cache.
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 1, 'persistent latch survives page state reset');
vm.runInContext('compacting = true; observeCompressionUsage(10); compacting = false', context);
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 1, 'usage during compression cannot rearm');
vm.runInContext('observeCompressionUsage(10); state.busy = true', context);
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 2, 'active turn schedules compression without interruption');
vm.runInContext('state.busy = false', context);
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 2, 'fresh below-threshold report rearms next crossing');
console.log('PASS: auto compression threshold, busy guard, persistent latch, stale usage and rearming');
