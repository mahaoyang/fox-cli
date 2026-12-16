import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copySettings, normalizeCreationSettings } from '../server/domain/creation-settings.mjs';
import { refreshSessionDefaults, rememberSessionDefaults } from '../server/domain/session-defaults.mjs';
const app={tools:{kiro:copySettings({}, {threshold:70})}}, legacy={id:'old',provider:'kiro',settings:copySettings({}, {threshold:61})};
const profiles=new Map([['old',legacy]]);
normalizeCreationSettings(app,profiles);
assert.equal(legacy.settingsSource,'remembered');
app.tools.kiro.threshold=90; refreshSessionDefaults(legacy,app.tools);
assert.equal(legacy.settings.threshold,undefined);
const fresh={settingsSource:'global',provider:'kiro'};
refreshSessionDefaults(fresh,app.tools); assert.equal(fresh.settings.threshold,undefined);
rememberSessionDefaults(fresh,null,{autoCompact:true}); app.tools.kiro.threshold=95; refreshSessionDefaults(fresh,app.tools);
assert.equal(fresh.settings.threshold,undefined); assert.equal(fresh.settings.autoCompact,true);
const data=await fs.mkdtemp(path.join(os.tmpdir(),'fox-defaults-'));
let child,base;
async function start() {
 child=spawn(process.execPath,['server.mjs'],{env:{...process.env,FOX_DATA_DIR:data,PORT:'0'},stdio:['ignore','pipe','pipe']});
 let output='';
 const port=await new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>reject(new Error('startup timeout')),15000);
  child.stdout.on('data',chunk=>{output+=chunk;const match=output.match(/FOX_READY:(\d+)/);if(match){clearTimeout(timeout);resolve(match[1]);}});
  child.once('exit',()=>{clearTimeout(timeout);reject(new Error(output));});
 });
 base=`http://127.0.0.1:${port}`;
}
async function stop(){child.kill();await once(child,'exit');child=null;}
async function api(url,body,method=body?'POST':'GET') {
 const res=await fetch(base+url,{method,headers:{'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const value=await res.json();assert.ok(res.ok,JSON.stringify(value));return value;
}
try {
 await start();
 const a=(await api('/api/instances',{name:'A',simulation:true})).instance;
 const b=(await api('/api/instances',{name:'B',simulation:true})).instance;
 assert.equal(a.settingsSource,'global');
 const old=await api(`/api/instances/${a.id}/sessions`,{});
 await api(`/api/instances/${a.id}/session-defaults`,{sessionId:old.sessionId,settings:{threshold:63}},'PATCH');
 await api('/api/settings',{tools:{kiro:{autoCompact:true,threshold:91}}},'PATCH');
 let state=(await api('/api/state')).instances;
 assert.equal(state.find(x=>x.id===a.id).cliThreshold,91);
 assert.equal(state.find(x=>x.id===b.id).cliThreshold,91);
 assert.equal(state.find(x=>x.id===a.id).conversations[0].settings.threshold,undefined);
 const next=await api(`/api/instances/${a.id}/sessions`,{});
 assert.equal(next.entry.settings.threshold,undefined);
 assert.equal(next.entry.settings.autoCompact,false,'full snapshot must not inherit a newly changed field');
 await api(`/api/instances/${a.id}/select-session`,{sessionId:old.sessionId,connect:false});
 assert.equal((await api(`/api/instances/${a.id}/session-defaults`)).settings.threshold,undefined,'restoring old sessions must not update defaults');
 await api(`/api/instances/${a.id}/session-defaults`,{reset:true},'PATCH');
 state=(await api('/api/state')).instances;
 assert.equal(state.find(x=>x.id===a.id).cliThreshold,91);
 assert.equal(state.find(x=>x.id===a.id).conversations[1].settings.threshold,undefined);
 await stop();await start();
 state=(await api('/api/state')).instances;
 assert.equal(state.find(x=>x.id===a.id).settingsSource,'global');
 assert.equal(state.find(x=>x.id===a.id).conversations[1].settings.threshold,undefined);
 await api('/api/settings',{tools:{kiro:{threshold:77}}},'PATCH');
 assert.equal((await api('/api/state')).instances.find(x=>x.id===a.id).cliThreshold,77);
 console.log('PASS: legacy snapshot migration, global/remembered defaults, full snapshot isolation, session restore, reset, and restart persistence');
} finally { if(child) await stop(); await fs.rm(data,{recursive:true,force:true}); }
