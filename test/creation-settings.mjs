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

assert.equal(copySettings({}, {autoResize:false}).autoResize, false);
assert.throws(() => copySettings({}, {autoResize:null}));

// Every switch snapshots independently across all three durable levels.
const defaults = copySettings({}, {autoResize:false,autoCompact:true,trustAllTools:false});
const ownedProfile = copySettings(defaults);
const ownedSession = copySettings(ownedProfile);
defaults.autoResize=true; defaults.autoCompact=false; defaults.trustAllTools=true;
assert.equal(ownedProfile.autoResize,false);
ownedProfile.autoResize=true;
assert.equal(ownedSession.autoResize,false);
const {sessionWorkSettings, liveSettingPatch, sessionImageResize} = await import('../shared/policies/settings.js');
const {settingSwitches} = await import('../public/modules/setting-schema.js');
assert.deepEqual(sessionWorkSettings(ownedSession),{autoResize:false,autoCompact:true,threshold:80});
assert.deepEqual(liveSettingPatch({autoResize:false,trustAllTools:true,autoCompact:'false'}),{autoResize:false});
assert.equal(sessionImageResize({sessionId:'one',settings:{autoResize:true},conversations:[{sessionId:'one',settings:ownedSession}]}),false);
assert.equal(sessionImageResize({sessionId:'one',conversations:[{sessionId:'one',settings:ownedSession}]},{autoResize:true}),true);
assert.ok(settingSwitches(ownedSession,{level:'cli',dataSetting:true}).includes('data-setting="autoResize"'));
const normApp={tools:{codex:{autoResize:false}}};
const normProfiles=new Map([['old',{id:'old',provider:'codex',settings:{autoCompact:false,trustAllTools:false}}],['explicit',{id:'explicit',provider:'codex',settings:{autoResize:false}}]]);
normalizeCreationSettings(normApp,normProfiles);
assert.equal(normProfiles.get('old').settings.autoResize,true);
assert.equal(normProfiles.get('old').settings.trustAllTools,false);
assert.equal(normProfiles.get('explicit').settings.autoResize,false);
const {persistedSwitches}=await import('../shared/policies/settings.js');
assert.equal(persistedSwitches(null).autoResize,true);
assert.equal(persistedSwitches({autoResize:false}).autoResize,false);
assert.equal(persistedSwitches({autoResize:'false'}).autoResize,true);
assert.equal(sessionWorkSettings({}).autoResize,true);
assert.equal(sessionImageResize({conversations:[]},{autoResize:'false'}),true);
const {SETTING_SCHEMA}=await import('../shared/policies/settings.js');
for(const [key,field] of Object.entries(SETTING_SCHEMA)) {
 assert.equal(typeof field.default,'boolean',`${key}: declare default`);
 assert.equal(typeof field.live,'boolean',`${key}: declare session mutability`);
 assert.ok(field.levels.length,`${key}: declare ownership`);
}

// Uncreated composers follow the latest template, even with legacy work values.
const {composerWorkSettings}=await import('../shared/policies/settings.js');
const previewProfile={settings:copySettings({}, {autoResize:false,autoCompact:true,threshold:65})};
const staleWork={draft:'keep',queue:[{text:'keep'}],autoResize:true,autoCompact:false,threshold:80};
assert.deepEqual(composerWorkSettings(previewProfile,staleWork),{...staleWork,autoResize:false,autoCompact:true,threshold:65});
previewProfile.settings=copySettings({}, {autoResize:true,autoCompact:false,threshold:90});
assert.equal(composerWorkSettings(previewProfile,staleWork).threshold,90);
assert.equal(sessionImageResize(previewProfile,{autoResize:false}),true);
previewProfile.sessionId='existing';
assert.deepEqual(composerWorkSettings(previewProfile,staleWork),staleWork);
assert.equal(staleWork.threshold,80,'reading a template must not mutate saved session work');

const {sessionCreationSettings}=await import('../shared/policies/settings.js');
for (const template of [{}, ownedProfile, {model:'',reasoningEffort:'',autoResize:false,autoCompact:true,trustAllTools:false,threshold:63}]) {
  const automatic=sessionCreationSettings(template);
  const dialog=sessionCreationSettings(template,sessionWorkSettings(template));
  assert.deepEqual(automatic,dialog,'both creation paths use the same template snapshot');
  assert.notEqual(automatic,template);
}
assert.equal(sessionCreationSettings({model:'',reasoningEffort:''}).reasoningEffort,'');
assert.deepEqual(sessionCreationSettings(ownedProfile,{autoResize:false,threshold:39}),{...sessionCreationSettings(ownedProfile),autoResize:false,threshold:39});

assert.equal(sessionTrustAllTools({settings:{trustAllTools:true}}),true);
assert.equal(sessionTrustAllTools({settings:{trustAllTools:false}}),false);
assert.equal(sessionTrustAllTools({trustAllTools:false,settings:{trustAllTools:true}}),false);
assert.equal(sessionTrustAllTools({trustAllTools:true,settings:{trustAllTools:false}}),true);
assert.equal(sessionTrustAllTools(undefined),false);
