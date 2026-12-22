import assert from 'node:assert/strict';
import { createProfileModelCatalog } from '../public/features/models/profile-catalog.js';
import { featuredModels } from '../public/features/models/featured.js';

const item = { id: 'a', provider: 'claude', sessionId: 's', status: 'running', settings: { model: 'default' } };
const effort = { id: 'reasoning_effort', currentValue: 'high' };
const state = { selected: item.id, configOptions: [
  { id: 'model', currentValue: 'opus', options: [{ value: 'opus', name: 'Opus 5.5' }] }, effort,
] };
const options = ['opus', 'sonnet'].map(value => ({ value, resolvedModel: 'claude-' + value + '-5-6' }));
let renders = 0;
globalThis.document = { querySelector: () => ({}) };
globalThis.fetch = async () => Response.json({ configOptions: [{ id: 'model', currentValue: 'default', options }] });
const catalog = createProfileModelCatalog({
  state, conversationScope: { latest: () => () => true },
  setConfigOptions: next => { state.configOptions = next; },
  rebuildCommands() {}, openModels() { renders++; },
});
await catalog.refreshProfileModels(item);
assert.deepEqual(featuredModels(catalog.modelChoices(), 'opus').map(m => m.resolvedModel), options.map(m => m.resolvedModel));
assert.equal(state.configOptions[0].currentValue, 'opus');
assert.equal(state.configOptions[1], effort);
assert.equal(renders, 1);
console.log('PASS: existing Claude sessions refresh aliases without changing model or effort');
