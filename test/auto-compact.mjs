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
// Falling below the threshold cannot rearm compression within the same turn.
context.state.contextUsage = 10;
await vm.runInContext('maybeAutoCompact()', context);
context.state.contextUsage = 90;
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 1, 'one compression per turn even after usage drops and rises');
vm.runInContext('beginCompressionTurn(); state.busy = true', context);
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 2, 'next turn rearms even when usage remains above threshold');
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 2, 'repeated events in the same turn cannot schedule twice');
vm.runInContext('state.busy = false; beginCompressionTurn()', context);
context.compactSession = async (_clear, automatic) => {
  assert.equal(automatic, true);
  count++;
  vm.runInContext('lockCompression(compressionKey())', context);
};
await vm.runInContext('maybeAutoCompact(true)', context);
assert.equal(count, 3, 'before-prompt compression executes before sending a queued prompt');
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 3, 'before-prompt compression consumes the turn allowance');
vm.runInContext('beginCompressionTurn()', context);
context.state.contextUsage = 10;
await vm.runInContext('maybeAutoCompact(true)', context);
assert.equal(count, 3, 'below threshold does not compress');
context.state.contextUsage = 90;
await vm.runInContext('maybeAutoCompact()', context);
assert.equal(count, 4, 'crossing threshold later in the turn can compress once');
console.log('PASS: auto compression threshold, per-turn allowance and queued prompt ordering');
