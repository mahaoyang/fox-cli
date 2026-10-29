import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const request = source.slice(source.indexOf('async function requestCompression('), source.indexOf("$('#compact-button').onclick"));
const drain = source.slice(source.indexOf('async function drainQueue('), source.indexOf('async function steerPrompt('));
const queues = new Map([['session', [{ id: 'a', text: 'first' }, { id: 'b', text: 'second' }]]]);
const operations = [];
const context = vm.createContext({
  saveActivityQueue() {}, activityFor: () => ({}),
  crypto: { randomUUID: () => 'compression' }, promptQueues: queues,
  state: { busy: true }, compacting: false, queueDraining: false, queueMayContinue: true,
  queueKey: () => 'session', activeQueue: () => queues.get('session'), renderQueue() {},
  selected: () => ({ status: 'running' }), maybeAutoCompact: async () => {}, applyPendingModelOptions: async () => true,
  compactSession: async (clear, auto) => { operations.push(auto ? 'auto-compact' : 'compact'); context.queueMayContinue = true; },
  executePrompt: async text => { operations.push(text); context.queueMayContinue = true; return 'completed'; }
});
vm.runInContext(request + '\n' + drain, context);
await vm.runInContext('requestCompression(true)', context);
assert.equal(operations.length, 0, 'must not interrupt active reply');
assert.deepEqual(queues.get('session').map(entry => entry.text), ['自动压缩', 'first', 'second']);
await vm.runInContext('requestCompression()', context);
assert.equal(queues.get('session').length, 3, 'coalesce pending compression');
await vm.runInContext('drainQueue()', context);
assert.equal(operations.length, 0);
context.state.busy = false;
await vm.runInContext('drainQueue()', context);
assert.deepEqual(operations, ['auto-compact', 'first', 'second']);
assert.equal(queues.get('session').length, 0);
context.state.busy = true;
context.queueMayContinue = false;
await vm.runInContext('requestCompression()', context);
context.state.busy = false;
await vm.runInContext('drainQueue()', context);
assert.equal(operations.length, 3, 'cancelled turn leaves compression pending until continue');
await vm.runInContext('queueMayContinue = true; drainQueue()', context);
assert.equal(operations.at(-1), 'compact');
console.log('PASS: visible priority compression, no interruption, deduplication, FIFO and stopped queue');
