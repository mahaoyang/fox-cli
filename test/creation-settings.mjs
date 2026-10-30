import assert from 'node:assert/strict';
import { copySettings, migrateCreationSettings } from '../server/creation-settings.mjs';
const app = { tools: { kiro: { autoCompact: true, threshold: 72, trustAllTools: false } } };
const profiles = new Map([['a', { id: 'a', provider: 'kiro' }]]);
const conversations = new Map([['a', new Map([['s', { workState: { autoCompact: false, threshold: 31, draft: 'keep', compactionBlocked: true }, trustAllTools: true }]])]]);
migrateCreationSettings(app, profiles, conversations, { simulation: false });
const profile = profiles.get('a'), entry = conversations.get('a').get('s');
assert.equal(profile.settings.threshold, 72);
assert.deepEqual(entry.settings, { model: '', reasoningEffort: '', autoResize: true, autoCompact: false, threshold: 31, trustAllTools: true });
assert.equal(entry.workState.draft, 'keep');
assert.equal(entry.workState.compactionBlocked, true);
app.tools.kiro.threshold = 95;
profile.settings.threshold = 63;
migrateCreationSettings(app, profiles, conversations, {});
assert.equal(profile.settings.threshold, 63);
assert.equal(entry.settings.threshold, 31);
const snapshot = JSON.stringify([app, profile, entry]);
migrateCreationSettings(app, profiles, conversations, {});
assert.equal(JSON.stringify([app, profile, entry]), snapshot);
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
const migrationApp={tools:{codex:{autoResize:true}}}, migrationProfiles=new Map([['p',{id:'p',provider:'codex',settings:ownedProfile}]]), migrationSessions=new Map([['p',new Map([['s',{settings:ownedSession,workState:{autoResize:false}}]])]]);
migrateCreationSettings(migrationApp,migrationProfiles,migrationSessions,{});
assert.equal(migrationSessions.get('p').get('s').settings.autoResize,false);
assert.equal(migrationSessions.get('p').get('s').workState.autoResize,false);

// A newly introduced switch has an explicit legacy default, independent of
// a parent's subsequently changed template. Corrupt old values cannot block boot.
const oldApp={tools:{codex:{autoResize:false}}};
const oldProfiles=new Map([['old',{id:'old',provider:'codex',settings:{autoCompact:false,trustAllTools:false}}],['explicit',{id:'explicit',provider:'codex',settings:{autoResize:false}}]]);
const oldChats=new Map([['old',new Map([['archived',{archivedAt:'2020-01-01',settings:{autoResize:null},workState:{draft:'keep',autoResize:false}}],['missing',{settings:{autoResize:'false'},workState:{queue:[]}}]])]]);
migrateCreationSettings(oldApp,oldProfiles,oldChats,{});
assert.equal(oldProfiles.get('old').settings.autoResize,true);
assert.equal(oldProfiles.get('old').settings.trustAllTools,false);
assert.equal(oldProfiles.get('explicit').settings.autoResize,false);
assert.equal(oldChats.get('old').get('archived').settings.autoResize,false);
assert.equal(oldChats.get('old').get('archived').workState.draft,'keep');
assert.equal(oldChats.get('old').get('missing').settings.autoResize,true);
const persisted=JSON.stringify([oldApp,[...oldProfiles],[...oldChats].map(([id,map])=>[id,[...map]])]);
migrateCreationSettings(oldApp,oldProfiles,oldChats,{});
assert.equal(JSON.stringify([oldApp,[...oldProfiles],[...oldChats].map(([id,map])=>[id,[...map]])]),persisted);
assert.equal(oldApp.schemaVersion,2);
const {persistedSwitches}=await import('../shared/policies/settings.js');
assert.equal(persistedSwitches(null).autoResize,true);
assert.equal(persistedSwitches({autoResize:false}).autoResize,false);
assert.equal(sessionWorkSettings({}).autoResize,true);
assert.equal(sessionImageResize({conversations:[]},{autoResize:'false'}),true);
const {SETTING_SCHEMA}=await import('../shared/policies/settings.js');
for(const [key,field] of Object.entries(SETTING_SCHEMA)) {
 assert.equal(typeof field.default,'boolean',`${key}: declare new-record default`);
 assert.equal(typeof field.legacyDefault,'boolean',`${key}: declare old-record fallback`);
 assert.equal(typeof field.live,'boolean',`${key}: declare session mutability`);
 assert.ok(field.levels.length,`${key}: declare ownership`);
}
oldApp.schemaVersion=99;
migrateCreationSettings(oldApp,oldProfiles,oldChats,{});
assert.equal(oldApp.schemaVersion,99,'migration must not downgrade a later schema');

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
