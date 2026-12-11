import { sessionTrustAllTools } from '../shared/policies/settings.js';
import assert from 'node:assert/strict';
import { copySettings, normalizeCreationSettings } from '../server/domain/creation-settings.mjs';
const app = { tools: { kiro: { autoCompact: true, threshold: 72, trustAllTools: false } } };
const profiles = new Map([['a', { id: 'a', provider: 'kiro' }]]);
normalizeCreationSettings(app, profiles);
const profile = profiles.get('a');
assert.equal(profile.settings.threshold, 72);
assert.equal(profile.settingsSource, 'remembered');
app.tools.kiro.threshold = 95;
profile.settings.threshold = 63;
normalizeCreationSettings(app, profiles);
assert.equal(profile.settings.threshold, 63);
const snapshot = JSON.stringify([app, profile]);
normalizeCreationSettings(app, profiles);
assert.equal(JSON.stringify([app, profile]), snapshot);
assert.throws(() => copySettings({}, { threshold: 0 }));
assert.throws(() => copySettings({}, { autoCompact: null }));
assert.throws(() => copySettings({}, null));
assert.notEqual(copySettings(profile.settings), profile.settings);
console.log('PASS: creation snapshots, independent settings, explicit false, idempotent migration and validation');

const template = copySettings({}, {reasoningEffort:'high'});
const profileCopy = copySettings(template);
const sessionCopy = copySettings(profileCopy, {reasoningEffort:'low'});
template.reasoningEffort = 'max';
assert.equal(profileCopy.reasoningEffort,'high');
assert.equal(sessionCopy.reasoningEffort,'low');
assert.throws(() => copySettings({}, {reasoningEffort:123}));

const modelTemplate = copySettings({}, { model: 'model-v1' });
const modelProfile = copySettings(modelTemplate);
modelTemplate.model = 'model-v2';
assert.equal(modelProfile.model, 'model-v1');
assert.throws(() => copySettings({}, { model: 1 }));
assert.throws(() => copySettings({}, { model: 'invalid\nmodel' }));

// Retired settings in existing profiles and new patches are ignored.
assert.deepEqual(copySettings({autoResize:true}, {autoResize:false}), copySettings());
const defaults = copySettings({}, {autoCompact:true,trustAllTools:false});
const ownedProfile = copySettings(defaults);
const ownedSession = copySettings(ownedProfile);
defaults.autoCompact=false; defaults.trustAllTools=true;
assert.equal(ownedProfile.autoCompact,true);
ownedProfile.autoCompact=false;
assert.equal(ownedSession.autoCompact,true);
const { sessionWorkSettings, liveSettingPatch, persistedSwitches } = await import('../shared/policies/settings.js');
const { settingSwitches } = await import('../public/modules/setting-schema.js');
assert.deepEqual(sessionWorkSettings(ownedSession),{autoCompact:true,threshold:80});
assert.deepEqual(liveSettingPatch({autoResize:false,trustAllTools:true,autoCompact:'false'}),{});
assert.deepEqual(liveSettingPatch({autoCompact:false}),{autoCompact:false});
assert.ok(!settingSwitches(ownedSession,{level:'cli',dataSetting:true}).includes('autoResize'));
assert.equal(persistedSwitches(null).trustAllTools,true);
assert.equal(persistedSwitches({autoCompact:true}).autoCompact,true);
const {SETTING_SCHEMA}=await import('../shared/policies/settings.js');
for(const [key,field] of Object.entries(SETTING_SCHEMA)) {
 assert.equal(typeof field.default,'boolean',`${key}: declare default`);
 assert.equal(typeof field.live,'boolean',`${key}: declare session mutability`);
 assert.ok(field.levels.length,`${key}: declare ownership`);
}

// Uncreated composers follow the latest template, even with legacy work values.
const {composerWorkSettings}=await import('../shared/policies/settings.js');
const previewProfile={settings:copySettings({}, {autoCompact:true,threshold:65})};
const staleWork={draft:'keep',queue:[{text:'keep'}],autoCompact:false,threshold:80};
assert.deepEqual(composerWorkSettings(previewProfile,staleWork),{...staleWork,autoCompact:true,threshold:65});
previewProfile.settings=copySettings({}, {autoCompact:false,threshold:90});
assert.equal(composerWorkSettings(previewProfile,staleWork).threshold,90);
previewProfile.sessionId='existing';
assert.deepEqual(composerWorkSettings(previewProfile,staleWork),staleWork);
assert.equal(staleWork.threshold,80,'reading a template must not mutate saved session work');

const {sessionCreationSettings}=await import('../shared/policies/settings.js');
for (const template of [{}, ownedProfile, {model:'',reasoningEffort:'',autoCompact:true,trustAllTools:false,threshold:63}]) {
  const automatic=sessionCreationSettings(template);
  const dialog=sessionCreationSettings(template,sessionWorkSettings(template));
  assert.deepEqual(automatic,dialog,'both creation paths use the same template snapshot');
  assert.notEqual(automatic,template);
}
assert.equal(sessionCreationSettings({model:'',reasoningEffort:''}).reasoningEffort,'');
assert.deepEqual(sessionCreationSettings(ownedProfile,{threshold:39}),{...sessionCreationSettings(ownedProfile),threshold:39});

assert.equal(sessionTrustAllTools({settings:{trustAllTools:true}}),true);
assert.equal(sessionTrustAllTools({settings:{trustAllTools:false}}),false);
assert.equal(sessionTrustAllTools({trustAllTools:false,settings:{trustAllTools:true}}),false);
assert.equal(sessionTrustAllTools({trustAllTools:true,settings:{trustAllTools:false}}),true);
assert.equal(sessionTrustAllTools(undefined),false);
