import assert from 'node:assert/strict';
import { createFactoryAdapter } from '../server/infrastructure/providers/factory.mjs';
import { createSessionDiscovery } from '../server/application/connections/discovery.mjs';
import { readContextUpdate } from '../shared/policies/context-usage/index.js';
import { extensions } from '../shared/policies/providers.js';
import { attachmentMode } from '../shared/policies/attachment-adapters/index.js';

// Observed from the official Droid 1.8.0 initialize response without account access.
const init = { agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {}, close: {}, fork: {} }, promptCapabilities: { image: true, embeddedContext: true } } };
const calls = [];
const discovery = createSessionDiscovery({
  instances: new Map([['factory', { provider: 'factory' }], ['kiro', { provider: 'kiro' }]]),
  initializations: new Map([['factory', init]]),
  rpc: async (...args) => { calls.push(args); return { sessions: [] }; },
});
assert.equal(discovery.operation('factory', 'compact'), 'session/compact');
assert.equal(discovery.operation('kiro', 'compact'), '_kiro/session/compact');
assert.deepEqual(extensions(init), [], 'do not invent usage or compression APIs');
await discovery.listSavedSessions('factory');
assert.deepEqual(calls.pop(), ['factory', 'session/list', {}]);
assert.doesNotThrow(() => discovery.requireSessionCapability('factory', 'load'));
assert.equal(attachmentMode('factory', { name: 'test.png', size: 100, imageSupported: true }), 'image');
assert.equal(readContextUpdate({ sessionUpdate: 'usage_update', used: 10, size: 100 }, { provider: 'factory' }).percentage, 10);
const wire = [];
const adapter = createFactoryAdapter({ call: async (method, params) => {
  wire.push({ method, params });
  if (method === 'session/new' || method === 'session/load') return { sessionId: 's', models: { currentModelId: 'a', availableModels: [{ modelId: 'a', name: 'A' }, { modelId: 'b', name: 'B' }] } };
  return {};
} });
const created = await adapter.call('session/new', { cwd: '/tmp', model: 'a', reasoningEffort: 'high', _meta: { kiro: { policyPreset: ['allow-all'] } } });
assert.deepEqual(wire[0].params, { cwd: '/tmp', mcpServers: [] });
assert.equal(created.configOptions[0].currentValue, 'a');
const changed = await adapter.call('session/set_config_option', { sessionId: 's', configId: 'model', value: 'b' });
assert.deepEqual(wire[1], { method: 'session/set_model', params: { sessionId: 's', modelId: 'b' } });
assert.equal(changed.configOptions[0].currentValue, 'b');
await adapter.call('session/load', { sessionId: 's', cwd: '/tmp', nativeSessionId: 'foreign', allowEmpty: true, _meta: { kiro: {} } });
assert.deepEqual(wire[2].params, { sessionId: 's', cwd: '/tmp', mcpServers: [] });
const modern = createFactoryAdapter({ call: async () => ({ sessionId: 'modern', configOptions: [{ id: 'model', currentValue: 'native' }] }) });
assert.equal((await modern.call('session/new', {})).configOptions[0].currentValue, 'native');
console.log('PASS Factory ACP: native capability gates, clean lifecycle parameters, legacy and modern models, images and usage updates');

// Factory context refresh reads the last native event without waking Droid.
const { createTaskQueryActions } = await import('../server/application/queries/task-actions.mjs');
const { contextTooltip } = await import('../shared/policies/context-usage/index.js');
const entry = { disconnected: true, events: [
  { update: { sessionUpdate: 'usage_update', used: 25, size: 100 } },
  { historyOnly: true, update: { sessionUpdate: 'usage_update', used: 99, size: 100 } },
] };
const queryContext = createTaskQueryActions({
  conversations: new Map([['factory', new Map([['s', entry]])]]), sessions: new Map(),
  rpc: () => assert.fail('context refresh must not call provider'),
  reconnectSession: () => assert.fail('context refresh must not reconnect'),
});
const cached = await queryContext({ operation: 'context', input: { sessionId: 's' }, id: 'factory', item: { provider: 'factory' } });
assert.equal(cached.value.result.context.percentage, 25);
assert.equal(cached.value.result.cached, true);
assert.match(contextTooltip(cached.value.result.context), /压缩阈值/);
entry.events.push({ update: { sessionUpdate: 'session_info_update', _meta: { fox: { contextUsageInvalidated: true } } } });
assert.equal((await queryContext({ operation: 'context', input: { sessionId: 's' }, id: 'factory', item: { provider: 'factory' } })).value.result.context, null);
console.log('PASS Factory context: cached native counters, history filtering, invalidation, zero provider requests');
