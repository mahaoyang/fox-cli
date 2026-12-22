import assert from 'node:assert/strict';
import { formatRelativePrice, codexModelRate, codexModelPrice, antigravityModelRate, antigravityModelPrice, formatDollarPrice } from '../public/components/model-pricing/prices.js';
for (const [value, expected] of [[1,'1×'],[.23,'0.2×'],[.034,'0.03×'],[.023,'0.02×'],[.0042,'0.004×'],[.0001,'<0.001×'],[NaN,'价格未知']]) assert.equal(formatRelativePrice(value),expected);
const choices = ['gpt-6-astra','gpt-6-luna','unknown'].map(value=>({value}));
assert.equal(codexModelRate(choices[0],choices),'1×');
assert.equal(codexModelRate(choices[1],choices),'0.01×');
assert.equal(codexModelRate(choices[2],choices),'价格未知');
assert.equal(codexModelRate({value:'gpt-6-luna-2026-10-01'},choices),'0.01×');
assert.equal(codexModelRate(choices[1],[choices[1]]),'1×');
assert.deepEqual(codexModelPrice({value:'gpt-6.1-sol'}), [2,10,.1]);
assert.deepEqual(codexModelPrice({value:'gpt-6-luna-2026-10-01'}), [.1,.5,.01]);
assert.equal(codexModelPrice({value:'unknown'}), null);
assert.equal(formatDollarPrice(.02), '$0.02');
assert.equal(formatDollarPrice(undefined), '—');
assert.equal(formatDollarPrice(0), '$0');
console.log('PASS: adaptive precision, price normalization, unknown models and dated aliases');

const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
} });
const { refreshMissingCodexPrices } = await import('../public/components/model-pricing/prices.js?cache-test');
const missing = [{ value: 'gpt-new' }];
let requests = 0;
const load = async () => { requests++; throw new Error('offline'); };
assert.equal(await refreshMissingCodexPrices(choices.slice(0, 2), load), false);
assert.equal(requests, 0);
await Promise.all([refreshMissingCodexPrices(missing, load), refreshMissingCodexPrices(missing, load)]);
assert.equal(requests, 1);

const reloaded = await import('../public/components/model-pricing/prices.js?restart-test');
await reloaded.refreshMissingCodexPrices(missing, load);
assert.equal(requests, 1);
const now = Date.now;
try {
  Date.now = () => now() + 3600000;
  await reloaded.refreshMissingCodexPrices(missing, async () => ({ 'gpt-new': [2, 10, null] }));
} finally { Date.now = now; }
const cached = await import('../public/components/model-pricing/prices.js?persisted-test');
assert.deepEqual(cached.codexModelPrice(missing[0]), [2, 10, null]);
assert.equal(await cached.refreshMissingCodexPrices(missing, load), false);
assert.equal(requests, 1);
console.log('PASS: missing-only fetch, concurrent requests, persistent cooldown and cached prices');

const { createCodexPriceCache } = await import('../server/infrastructure/providers/codex-pricing.mjs');
const { mkdtemp, rm } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const directory = await mkdtemp(join(tmpdir(), 'fox-codex-prices-'));
const originalFetch = globalThis.fetch;
let upstreamRequests = 0;
globalThis.fetch = async () => {
  upstreamRequests++;
  return new Response(`### Standard pricing data

| Model | Short context input | Short context output | Short context cached input | Long context input |
| --- | --- | --- | --- | --- |
| gpt-new | $2 | $10 | - | $4 |

### Fast pricing data

| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-new | $4 | $20 | $0.2 |
`);
};
try {
  const loadPrices = createCodexPriceCache(directory);
  const results = await Promise.all([loadPrices(['gpt-new']), loadPrices(['gpt-new'])]);
  for (const result of results) assert.deepEqual(result['gpt-new'], [2, 10, null]);
  const restarted = createCodexPriceCache(directory);
  assert.deepEqual((await restarted(['gpt-new']))['gpt-new'], [2, 10, null]);
  assert.equal((await restarted(['gpt-unlisted']))['gpt-unlisted'], undefined);
  assert.equal(upstreamRequests, 1);
} finally {
  globalThis.fetch = originalFetch;
  await rm(directory, { recursive: true, force: true });
}
console.log('PASS: backend price persistence and Standard short-context parsing');

const { createPricing } = await import('../public/components/model-pricing/model-pricing.js');
const { createModelsController } = await import('../public/features/models/controller.js');
const { storeProfileUsage, usageFor } = await import('../public/components/account-usage/profile-quota.js');
const pricing = createPricing(usageFor);
const profile = { id: 'ccr-profile', provider: 'ccr' };
const originalDocument = globalThis.document;
try {
  const controls = new Map();
  globalThis.document = {
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector(selector) {
      if (!controls.has(selector)) controls.set(selector, {});
      return controls.get(selector);
    },
  };
  storeProfileUsage(profile, { model_reference_prices: { 'claude-test': [1, 3, null] } });
  const { modelRate } = createModelsController({
    pricing,
    selected: () => profile,
    modelChoices: () => choices,
  });
  // The selected model ID can be rendered before its catalog entry is available.
  assert.equal(modelRate(undefined), '价格未知');
  assert.equal(modelRate(choices[0]), '1×');
} finally {
  if (originalDocument === undefined) delete globalThis.document;
  else globalThis.document = originalDocument;
}
console.log('PASS: CCR model rate when the selected model is missing from the catalog');

const agyChoices = [
  { value: 'MODEL_GEMINI_4_NEON', name: 'Gemini 4 Neon' },
  { value: 'MODEL_GEMINI_4_CARBON', name: 'Gemini 4 Carbon' },
  { value: 'MODEL_GEMINI_4_HYDROGEN', name: 'Gemini 4 Hydrogen' },
  { value: 'MODEL_ORCHESTRATOR_NEON', name: 'Orchestrator (Neon)' },
  { value: 'MODEL_ORCHESTRATOR_CARBON', name: 'Orchestrator (Carbon)' },
  { value: 'MODEL_ORCHESTRATOR_ARGON', name: 'Orchestrator (Argon)' },
  { value: 'claude-opus-5.5', name: 'Claude Opus 5.5' },
  { value: 'claude-sonnet-5-5-2026-11-01', name: 'Claude Sonnet 5.5' },
];
assert.deepEqual(antigravityModelPrice(agyChoices[0]), [3, 15, .15]);
assert.deepEqual(antigravityModelPrice(agyChoices[1]), [4, 20, .2]);
assert.deepEqual(antigravityModelPrice(agyChoices[2]), [1.5, 7.5, .075]);
assert.deepEqual(antigravityModelPrice({ value: 'gemini-helium', name: 'Gemini Helium' }), [1.5, 7.5, .075]);
assert.equal(antigravityModelPrice(agyChoices[3]), null);
assert.equal(antigravityModelPrice(agyChoices[4]), null);
assert.equal(antigravityModelPrice(agyChoices[5]), null);
assert.deepEqual(antigravityModelPrice(agyChoices[6]), [4, 20, .2]);
assert.deepEqual(antigravityModelPrice(agyChoices[7]), [2, 10, .1]);
assert.equal(antigravityModelRate(agyChoices[0], agyChoices), '0.8×');
assert.equal(antigravityModelRate(agyChoices[1], agyChoices), '1×');
assert.equal(antigravityModelRate(agyChoices[2], agyChoices), '0.4×');
assert.equal(antigravityModelRate(agyChoices[3], agyChoices), '价格未知');
assert.equal(antigravityModelRate(agyChoices[6], agyChoices), '1×');
assert.equal(antigravityModelRate(agyChoices[7], agyChoices), '0.5×');
console.log('PASS: Antigravity static reference prices and Orchestrator unknown pricing');

const { createViewScope } = await import('../public/core/view-scope.js');
try {
  const controls = new Map();
  let renders = 0;
  globalThis.document = {
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector(selector) {
      if (!controls.has(selector)) {
        const classes = new Set(['hidden']);
        controls.set(selector, {
          classList: { contains: name => classes.has(name), add: name => classes.add(name), remove: name => classes.delete(name), toggle() {} },
          set innerHTML(_html) { renders++; },
          insertAdjacentHTML() {},
        });
      }
      return controls.get(selector);
    },
  };
  const requests = [];
  const { openModels } = createModelsController({
    pricing,
    state: { configOptions: [] }, selected: () => profile,
    conversationScope: createViewScope(() => profile.id),
    queueKey: () => null, modelChoices: () => choices,
    refreshProfileModels() {},
    refreshCredits: () => new Promise(resolve => requests.push(resolve)),
  });
  openModels();
  document.querySelector('#model-menu').classList.add('hidden');
  openModels();
  assert.equal(renders, 2);
  requests[0]();
  await Promise.resolve();
  assert.equal(renders, 2, 'a closed menu cannot update the reopened menu');
  requests[1]();
  await Promise.resolve();
  assert.equal(renders, 3, 'the current menu can refresh its pricing');
} finally {
  if (originalDocument === undefined) delete globalThis.document;
  else globalThis.document = originalDocument;
}
console.log('PASS: reopening the model menu isolates delayed pricing feedback');

{
  const { createPricing } = await import('../public/components/model-pricing/model-pricing.js');
  const claude = createPricing(), profile = { provider: 'claude' };
  const models = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-unlisted'].map(value => ({ value }));
  assert.equal(claude.hasRate(profile), true);
  assert.deepEqual(models.map(model => claude.modelRate(profile, model, models)), ['1×', '0.5×', '0.3×', '0.01×', '价格未知']);
  assert.equal(claude.hasRate({ provider: 'deepseek' }), false);
  assert.equal(claude.modelRate({ provider: 'deepseek' }, { value: 'deepseek-chat' }, []), '');
  console.log('PASS: Claude rate is derived from the maintained price table relative to the most expensive model');
}

for (const [family, expected] of [['opus', [4, 20, .2]], ['sonnet', [2, 10, .1]]]) {
  const id = 'claude-' + family + '-5-6';
  for (const provider of ['claude', 'ccr', 'antigravity']) {
    for (const model of [{ value: 'default', resolvedModel: id }, { value: family, resolvedModel: id },
      { value: id }, { value: id.replace('5-6', '5.6') }, { value: id + '-20261221' }]) {
      assert.deepEqual(pricing.modelPrice({ provider }, model), expected);
      assert.equal(pricing.modelRate({ provider }, model, [model]), '1×');
    }
    assert.equal(pricing.modelPrice({ provider }, { value: 'claude-opus-99' }), null);
  }
  const override = createPricing(() => ({ model_reference_prices: { [id]: [9, 45, .9] } }));
  assert.deepEqual(override.modelPrice(profile, { value: id }), [9, 45, .9]);
}
console.log('PASS: Claude 5.6 prices, rates and CCR overrides across providers');
