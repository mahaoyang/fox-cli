import assert from 'node:assert/strict';
import { createComposerDefaults } from '../public/features/composer/defaults.js';
import { reconcileProfiles } from '../public/modules/profile-state.js';
import { cliSettings } from '../server/domain/creation-settings.mjs';

const state = { instances: ['codex', 'codex', 'claude'].map((provider, id) => ({ provider, id })) };
const defaults = createComposerDefaults({ state, selected: () => state.instances[0], render() {} });
const old = cliSettings({}, { threshold: 65 });
const next = cliSettings(old, { threshold: 74 });
assert.equal(cliSettings(next).thresholdRevision, next.thresholdRevision);
let finish;
globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
const saving = defaults.saveThreshold('codex', 65);
defaults.applyThreshold('codex', next.threshold, next.thresholdRevision);
finish(Response.json({ settings: { tools: { codex: old } } }));
await saving;
defaults.applyThreshold('codex', 65, old.thresholdRevision);
reconcileProfiles(state.instances, [{ id: 0, provider: 'codex', cliThreshold: 65, thresholdRevision: old.thresholdRevision }]);
assert.deepEqual(state.instances.map(item => item.cliThreshold), [74, 74, undefined]);
