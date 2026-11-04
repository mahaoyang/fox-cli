import { createTaskActions } from '../server/application/tasks/actions.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { kiroModelOptions, mergeKiroModelCatalog } from '../shared/policies/kiro-model-options.js';
import { createProviderRuntime } from '../server/application/connections/runtime.mjs';
import { discoverKiroModelTemplate } from '../server/infrastructure/providers/kiro-model-template.mjs';
import { createTasksRoutes } from '../server/transport/tasks.mjs';

// ACP's template is available before any user session exists. CLI list-models
// supplies prices but omits these per-model reasoning capabilities.
const template = { configOptions: [{ id: 'model', type: 'select', currentValue: 'auto', options: [
  { value: 'auto', _meta: { kiro: { hasEffort: false } } },
  { value: 'reasoner', _meta: { kiro: { hasEffort: true, effortLevels: ['low', 'high'], defaultEffortLevel: 'high' } } },
  { value: 'plain', _meta: { kiro: { hasEffort: false } } },
] }] };
const prices = { configOptions: [{ id: 'model', currentValue: 'auto', options: [
  { value: 'auto', _meta: { kiro: { rateMultiplier: 1 } } },
  { value: 'reasoner', _meta: { kiro: { rateMultiplier: 2 } } },
  { value: 'plain' },
] }] };
const merged = mergeKiroModelCatalog(prices, template);
const select = (model, effort) => kiroModelOptions(merged, [], model, effort);
assert.equal(select('auto').configOptions.length, 1, 'auto never advertises a manual setting');
assert.equal(select('reasoner').configOptions[1].currentValue, 'high');
assert.equal(select('reasoner', 'low').configOptions[1].currentValue, 'low');
assert.equal(select('reasoner', 'invalid').configOptions[1].currentValue, 'high');
assert.equal(select('plain').configOptions.length, 1);
assert.equal(select('reasoner').configOptions[0].options[1]._meta.kiro.rateMultiplier, 2);
assert.equal(prices.configOptions[0].options[1]._meta.kiro.hasEffort, undefined, 'merging does not mutate cached data');
assert.deepEqual(mergeKiroModelCatalog(prices, {}), prices, 'old CLI fallback');

const processRef = {}, kiroModels = new Map(), kiroModelRefreshes = new Map();
const conversations = new Map(), acpProcesses = new Map([['p', processRef]]);
const initializations = new Map([['p', { agentCapabilities: { _meta: { kiro: { extensionMethods: ['_kiro/config/template'] } } } }]]);
const calls = [], published = [];
const rpc = async (id, method) => { calls.push(method); if (method === 'authenticate') return {}; assert.equal(method, '_kiro/config/template'); return template; };
const runtime = createProviderRuntime({
  runtimes: { resolve: async () => 'kiro-cli' }, acpProcesses, initializations, conversations, kiroModels, kiroModelRefreshes,
  rpc, assertProxy() {}, rememberModelCatalog() {}, publish: (...args) => published.push(args),
  spawn() {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    setImmediate(() => {
      child.stdout.write(JSON.stringify({ models: prices.configOptions[0].options.map(o => ({ model_id: o.value, rate_multiplier: o._meta?.kiro?.rateMultiplier })), default_model: 'auto' }));
      child.emit('close', 0);
    });
    return child;
  },
});
const item = { id: 'p', provider: 'kiro', settings: { model: 'reasoner', reasoningEffort: 'low' } };
await runtime.refreshKiroModels(item, {}, processRef);
assert.equal(kiroModels.get('p').configOptions[1].currentValue, 'low');
assert.equal(conversations.size, 0, 'discovery creates no conversation');
assert.equal(published.at(-1)[1], 'model-options');
const route = createTasksRoutes({ execute: createTaskActions({ acpProcesses, conversations, kiroModels, kiroModelRefreshes, rpc, initializations }) });
let response;
await route({ req: { method: 'GET' }, res: { writeHead() {}, end(body) { response = JSON.parse(body); } },
  url: new URL('http://localhost/model-options?model=reasoner&reasoningEffort=high'), id: 'p', action: 'model-options', item });
assert.equal(response.configOptions[1].currentValue, 'high', 'no-session picker previews model-specific effort');
assert.equal(item.settings.reasoningEffort, 'low', 'preview preserves saved defaults');
assert.equal(calls.length, 3, 'connection and picker both discover session-free capabilities');
console.log('PASS: Kiro session-free reasoning discovery, preview, saved defaults, auto and unsupported models');

let authenticated = false, attempts = 0;
const discovered = await discoverKiroModelTemplate({
  init: initializations.get('p'), isCurrent: () => true, wait: async () => {},
  call: async (method) => {
    if (method === 'authenticate') { authenticated = true; return {}; }
    assert.ok(authenticated, 'authenticate must precede template discovery');
    return ++attempts === 1 ? { configOptions: [] } : template;
  },
});
assert.equal(discovered, template);
assert.equal(attempts, 2, 'waits for the asynchronous registry refresh without creating a session');

// Exercise the actual composer rendering block for the screenshot's empty-session state.
const { readFile } = await import('node:fs/promises');
const { effortOption, effortChoices, effortNames } = await import('../shared/policies/reasoning.js');
const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const start = source.indexOf('  const depth = effortOption(state.configOptions);', source.indexOf('function renderUsage()'));
const end = source.indexOf("  $('#current-model').disabled", start);
const render = new Function('$', 'state', 'selected', 'value', 'pending', 'option', 'hasSession', 'effortOption', 'effortChoices', 'effortNames', source.slice(start, end));
for (const [value, effort, label, disabled] of [['auto', '', null, null], ['reasoner', 'low', /低/, false]]) {
  const nodes = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { classList: { toggle(name, on) { this[name] = on; } } });
    return nodes.get(id);
  };
  const configOptions = select(value, effort).configOptions;
  render($, { configOptions }, () => ({ provider: 'kiro', status: 'running', settings: { model: value, reasoningEffort: effort } }), value, null, configOptions[0], false, effortOption, effortChoices, effortNames);
  // auto has no manual effort levels, so the composer effort control is hidden. Its explanation appears in the model dialog.
  assert.equal($('#current-effort').classList.hidden, label === null);
  if (label) {
    assert.match($('#current-effort').textContent, label);
    assert.equal($('#current-effort').disabled, disabled);
  }
}
console.log('PASS: empty-session composer shows manual effort for supported models and hides it for auto');
