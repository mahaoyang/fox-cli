import assert from 'node:assert/strict';
import { copySettings } from '../server/domain/creation-settings.mjs';
import { transferSettings, applyTransferSettings, transferredWorkState } from '../server/application/sessions/transfer-settings.mjs';
const source={provider:'kiro'}, target={provider:'codex',settings:copySettings({}, {model:'target-model',reasoningEffort:'low',trustAllTools:false})};
const entry={settings:copySettings({}, {model:'foreign-model',reasoningEffort:'ultra',threshold:63,autoResize:false}),workState:{draft:'keep',queue:[{id:'q',text:'keep',editing:true}],pendingModelOptions:{model:'foreign-pending',effort:'ultra',effortId:'foreign-id'},compactionBlocked:true,queueConsumed:['q'],revision:999}};
const settings=transferSettings(source,target,entry);
assert.equal(settings.model,'target-model');assert.equal(settings.reasoningEffort,'low');assert.equal(settings.trustAllTools,false);assert.equal(settings.threshold,63);
const work=transferredWorkState(entry.workState,settings);
assert.equal(work.pendingModelOptions,null);assert.equal(work.compactionBlocked,false);assert.equal(work.draft,'keep');assert.equal(work.queue[0].editing,undefined);assert.equal(work.queueConsumed,undefined);assert.equal(work.revision,undefined);
const original=JSON.stringify(target);
const created={configOptions:[{id:'model',currentValue:'supported-model',options:[{value:'supported-model'}]},{id:'new-effort-id',type:'select',category:'thought_level',currentValue:'medium',options:[{value:'medium'},{value:'low'}]}]};
const calls=[];
const actual=await applyTransferSettings(created,settings,target.settings,async(id,value)=>{calls.push([id,value]);created.configOptions.find(o=>o.id===id).currentValue=value;return {configOptions:created.configOptions};});
assert.equal(actual.model,'supported-model');assert.equal(actual.reasoningEffort,'low');assert.deepEqual(calls,[['new-effort-id','low']]);assert.equal(JSON.stringify(target),original);
// Returning to Kiro reads its current defaults, never an old migration's model.
const back=transferSettings(target,{provider:'kiro',settings:copySettings({}, {model:'new-kiro',reasoningEffort:'high'})},{settings:actual,workState:work});
assert.equal(back.model,'new-kiro');assert.equal(back.reasoningEffort,'high');assert.equal(back.threshold,63);
console.log('PASS: cross-CLI parameters, supported target choices, transient state removal, unchanged account defaults and fresh return-trip defaults');
