import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-test-'));
const mock = path.join(dir, 'kiro');
await fs.writeFile(mock, `#!/usr/bin/env node
const fs=require('fs'), rl=require('readline');
if(process.argv[2]==='chat'){console.log(JSON.stringify({default_model:'auto',models:[{model_id:'auto',model_name:'Auto',rate_multiplier:1},{model_id:'test-model',model_name:'Test Model',rate_multiplier:0.25}]}));}
else if(process.argv[2]==='login'){console.log('https://example.com/device code: ABCD-EFGH');fs.writeFileSync(process.env.HOME+'/login-env.json',JSON.stringify(process.env));setTimeout(()=>{const {DatabaseSync}=require('node:sqlite');fs.mkdirSync(process.env.XDG_DATA_HOME+'/kiro-cli',{recursive:true});const db=new DatabaseSync(process.env.XDG_DATA_HOME+'/kiro-cli/data.sqlite3');db.exec("CREATE TABLE auth_kv(key TEXT PRIMARY KEY,value TEXT); INSERT INTO auth_kv VALUES ('token','new-token');");db.close();process.exit(0)},300);}
else { let n=0,held=null;const store=process.env.HOME+'/mock-sessions.json';let saved=fs.existsSync(store)?JSON.parse(fs.readFileSync(store)):{};const persist=()=>fs.writeFileSync(store,JSON.stringify(saved));const percentages=new Map(); rl.createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);if(q.method==='session/cancel'){if(q.id!=null)throw new Error('cancel must be a notification');if(held){console.log(JSON.stringify({jsonrpc:'2.0',id:held.id,result:{stopReason:'cancelled'}}));held=null;}return;}if(q.id==null)return;if(q.method==='session/prompt'&&q.params.prompt.at(-1).text.startsWith('FOX_DURABLE_TEST ')){const launch=q.params.prompt.find(block=>block.text?.startsWith('[Fox 跨退出后台任务]'))?.text.split('\\n').find(line=>line.startsWith('ELECTRON_RUN_AS_NODE='));const answer=launch&&require('node:child_process').spawnSync('/bin/sh',['-c',launch],{input:q.params.prompt.at(-1).text.slice(17),timeout:16000});if(answer?.status!==0){console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32603,message:answer?.stderr?.toString()||'missing scoped launcher'}}));return;}}if(q.method==='session/prompt'&&q.params.prompt.at(-1).text==='WAIT_CANCEL'){held=q;return;}let result={};if(q.method==='initialize')result={protocolVersion:1,agentInfo:{name:'Mock'},agentCapabilities:{loadSession:true,sessionCapabilities:{...(fs.existsSync(process.env.HOME+'/no-list')?{}:{list:{}}),close:{},delete:{}},_meta:{kiro:{extensionMethods:['_kiro/session/compact','_kiro/session/context','_kiro/account/getUsage']}}}};if(q.method==='_kiro/account/getUsage')result={success:true,data:{planName:'Test',usageBreakdowns:[{resourceType:'CREDIT',used:125.5,limit:1000,hasLimit:true}],bonusCredits:[],addOnCredits:[]}};if(q.method==='session/new')result={sessionId:'s'+Date.now()+'_'+(++n),receivedCwd:q.params.cwd,receivedMeta:q.params._meta,processCwd:process.cwd(),configOptions:[{id:'model',type:'select',currentValue:'auto',options:[{value:'auto',name:'Auto'},{value:'test-model',name:'Test Model',_meta:{kiro:{rateMultiplier:0.25,rateUnit:'Credit'}}}]}]};if(q.method==='session/new'){saved[result.sessionId]={...result,cwd:q.params.cwd,events:[]};persist();}if(q.method==='session/list')result={sessions:Object.values(saved).map(s=>({sessionId:s.sessionId,cwd:s.cwd,title:'Saved '+s.sessionId,updatedAt:new Date().toISOString()}))};if(q.method==='session/load'){result=saved[q.params.sessionId];if(result)for(const params of result.events)console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params}));else {console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{message:'not found'}}));return;}}if(q.method==='session/delete'){delete saved[q.params.sessionId];persist();}if(q.method==='session/set_config_option')result={configOptions:[{id:'model',type:'select',currentValue:q.params.value,options:[{value:'auto',name:'Auto'},{value:'test-model',name:'Test Model',_meta:{kiro:{rateMultiplier:0.25,rateUnit:'Credit'}}}]}]};if(q.method==='_kiro/session/context'&&q.params.subcommand!=='show')throw new Error('context query requires subcommand show');if(q.method==='_kiro/session/context')console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:q.params.sessionId,update:{sessionUpdate:'session_info_update',_meta:{kiro:{kind:'context_usage',usagePercentage:percentages.get(q.params.sessionId)??1}}}}}));if(q.method==='_kiro/session/compact'){const mode=fs.existsSync(process.env.HOME+'/compact-mode')?fs.readFileSync(process.env.HOME+'/compact-mode','utf8'):'success';result=mode==='failure'?{compacted:false,message:'test rejection'}:mode==='event'?{}:{compacted:true};if(mode==='event')setTimeout(()=>console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:q.params.sessionId,update:{sessionUpdate:'session_info_update',_meta:{kiro:{kind:'summarization_completed'}}}}})),50);}if(q.method==='session/prompt'){if(saved[q.params.sessionId]){saved[q.params.sessionId].events.push({sessionId:q.params.sessionId,update:{sessionUpdate:'user_message_chunk',content:{type:'text',text:q.params.prompt.at(-1).text}}},{sessionId:q.params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'reply'}}});persist();}if(q.params.prompt.at(-1).text==='UPDATE_MODELS')console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:q.params.sessionId,update:{sessionUpdate:'config_option_update',configOptions:[{id:'model',type:'select',currentValue:'dynamic',options:[{value:'dynamic',name:'Dynamic Model',_meta:{kiro:{rateMultiplier:1.3,rateUnit:'Credit'}}}]}]}}}));if(q.params.prompt.at(-1).text==='USAGE')percentages.set(q.params.sessionId,42.75);if(q.params.prompt.at(-1).text==='USAGE')console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:q.params.sessionId,update:{sessionUpdate:'session_info_update',_meta:{kiro:{kind:'context_usage',usagePercentage:42.75}}}}}));if(q.params.prompt.at(-1).text==='CRASH')process.exit(3); console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:q.params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'reply'}}}}));result={stopReason:'end_turn'};}console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result}));}); }
`, {mode:0o700});
const proxy=path.join(dir,'sing-box');
await fs.writeFile(proxy, `#!/usr/bin/env node
const fs=require('fs'),net=require('net');if(process.argv[2]==='check'){const check=JSON.parse(fs.readFileSync(process.argv[4]));if(check.outbounds[0].server==='rejected.example'){console.error('test rejected outbound');process.exit(1)}process.exit(0)}const c=JSON.parse(fs.readFileSync(process.argv[4]));net.createServer(s=>s.end()).listen(c.inbounds[0].listen_port,'127.0.0.1');`, {mode:0o700});
const openerDir = path.join(dir, 'openers'); await fs.mkdir(openerDir);
for (const name of ['explorer.exe', 'xdg-open', 'open']) await fs.writeFile(path.join(openerDir, name), '#!/usr/bin/env node\nrequire("fs").writeFileSync('+JSON.stringify(path.join(dir, 'opened-directory'))+',process.argv[2]);', {mode:0o700});
const port=14177, base=`http://127.0.0.1:${port}`;
let server;
async function boot(){server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',FOX_DATA_DIR:dir,PATH:openerDir+path.delimiter+process.env.PATH},stdio:['ignore','pipe','pipe']});await once(server.stdout,'data');}
async function call(route='',method='GET',body){const r=await fetch(base+'/api/'+route,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const v=await r.json();if(!r.ok)throw Error(v.error);return v;}
async function removeSession(route, value) { await call(route+'/archive-session','POST',{sessionId:value.sessionId}); return call(route+'/delete-session','POST',value); }
async function readLoginEnv(home) {
  const deadline = Date.now() + 2000;
  do {
    const staging = (await fs.readdir(home)).find(name => name.startsWith('.login-'));
    if (staging) {
      try { return JSON.parse(await fs.readFile(path.join(home, staging, 'login-env.json'), 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await new Promise(resolve => setTimeout(resolve, 15));
  } while (Date.now() < deadline);
  throw new Error('未收到模拟登录环境');
}
let checks=0;function check(v){assert.ok(v);checks++;}
try{
await boot();
const openedAssets = await call('channels/assets/open-dir', 'POST');
check(openedAssets.path === path.join(dir, 'channel-bridge', 'data', 'assets'));
check((await fs.stat(openedAssets.path)).isDirectory());
await new Promise(r=>setTimeout(r,150));
check((await fs.readFile(path.join(dir,'opened-directory'),'utf8')).replaceAll('\\', '/').endsWith('/channel-bridge/data/assets'));
const lifecycleChannel = 'integration-channel';
await call('channels', 'POST', { channelId: lifecycleChannel, name: '测试频道' });
await assert.rejects(call(`channels/${lifecycleChannel}`, 'PATCH', { name: ' ' }), /频道名称不能为空/);
await call(`channels/${lifecycleChannel}`, 'PATCH', { name: ' -改名后的频道 ' });
check((await call('channels/status')).channels.find(channel => channel.channel_id === lifecycleChannel)?.name === '-改名后的频道');
const lifecycleAssetPath = path.join(dir, 'channel-test.png');
await fs.writeFile(lifecycleAssetPath, 'test file');
await call('channels/assets', 'POST', { path: lifecycleAssetPath, channel: lifecycleChannel, copy: false });
const archivedChannel = await call(`channels/${lifecycleChannel}`, 'DELETE');
check(archivedChannel.status === 'archived' && archivedChannel.unassigned_assets === 1);
check((await call('channels/assets?scope=unassigned')).assets.length === 1);
check((await call('channels/assets/audit')).unassigned.length === 1);
const purgePreview = await call(`channels/${lifecycleChannel}/purge`);
check(purgePreview.assets.length === 1 && purgePreview.files.length === 0);
await assert.rejects(call(`channels/${lifecycleChannel}/purge`, 'POST', { confirmation: '0'.repeat(64) }), /预览/);
checks++;
await call(`channels/${lifecycleChannel}/purge`, 'POST', { confirmation: purgePreview.confirmation });
check((await fs.stat(lifecycleAssetPath)).isFile());
check(!(await call('channels/status')).channels.some(channel => channel.channel_id === lifecycleChannel));
const create=async name=>(await call('instances','POST',{name,kiroPath:mock,singboxPath:proxy})).instance;
const a=await create('A'),b=await create('B');const route=`instances/${a.id}`;
check((await call('state')).instances.length===2);
// Global followers track new-session defaults; remembered accounts and existing sessions stay independent.
await call('settings','PATCH',{tools:{kiro:{autoCompact:true,threshold:71,trustAllTools:false}}});
check((await call('state')).instances.find(i=>i.id===a.id).settings.autoCompact===true);
const templated=await create('Template');
check(templated.settings.autoCompact===true && templated.settings.threshold===71 && templated.settings.trustAllTools===false);
await call('settings','PATCH',{tools:{kiro:{threshold:92}}});
const tr=`instances/${templated.id}`;
const ts=await call(tr+'/sessions','POST',{});
check(ts.entry.workState.threshold===92 && ts.entry.trustAllTools===false);
await call(tr+'/session-defaults','PATCH',{sessionId:ts.sessionId,settings:{autoCompact:false,threshold:66,trustAllTools:true}});
check((await call(tr+'/select-session','POST',{sessionId:ts.sessionId,connect:false})).workState.threshold===92);
const ts2=await call(tr+'/sessions','POST',{});
check(ts2.entry.workState.threshold===66 && ts2.entry.workState.autoCompact===false && ts2.entry.trustAllTools===true);
await call(tr+'/work-state','PATCH',{sessionId:ts.sessionId,value:{autoCompact:false,threshold:35}});
check((await call('state')).instances.find(i=>i.id===templated.id).settings.threshold===66);
check((await call('settings')).settings.tools.kiro.threshold===92);
await call(tr,'DELETE');
await call('settings','PATCH',{tools:{kiro:{autoCompact:false,threshold:80,trustAllTools:true}}});

await call(route+'/start','POST',{});check((await call('state')).instances[0].conversations.length===0);
let options; for (let i=0;i<30;i++){options=await call(route+'/model-options');if(options.configOptions.length)break;await new Promise(resolve=>setTimeout(resolve,50));}
check(options.configOptions[0].currentValue==='auto' && options.configOptions[0].options[1]._meta.kiro.rateMultiplier===0.25);
await assert.rejects(call(route+'/model','POST',{sessionId:null,value:'invalid'}),/可用列表/);checks++;
check((await call(route+'/model','POST',{sessionId:null,value:'test-model'})).session.configOptions[0].currentValue==='test-model');
const s1=await call(route+'/sessions','POST',{}),s2=await call(route+'/sessions','POST',{});check(s1.sessionId!==s2.sessionId);
// Durable UI work is owned by each profile/session, and survives backend restarts.
await call('defaults','PATCH',{'simulation':false,'trust-tools':false,'cleanup-workspace':true});
await call(route+'/work-state','PATCH',{sessionId:'@new',value:{draft:'profile draft'}});
await call(route+'/queue','POST',{sessionId:s1.sessionId,action:'pause'});
await call(route+'/work-state','PATCH',{sessionId:s1.sessionId,value:{draft:'session draft',queue:[{id:'q',text:'next',editing:true}],autoCompact:true,threshold:85,compactionBlocked:true}});
await call(route+'/work-state','PATCH',{sessionId:s2.sessionId,value:{draft:'other',autoCompact:false}});
await assert.rejects(call(route+'/work-state','PATCH',{sessionId:'missing',value:{draft:'orphan'}}),/不存在/);checks++;
await assert.rejects(call(`instances/${b.id}/work-state`,'PATCH',{sessionId:s1.sessionId,value:{draft:'wrong profile'}}),/不存在/);checks++;
server.kill();await once(server,'exit');await boot();
const restoredState=await call('state');
check(restoredState.formDefaults['trust-tools']===false && restoredState.formDefaults['cleanup-workspace']===true);
const restoredWork=restoredState.instances.find(i=>i.id===a.id);
check(restoredWork.workState.draft==='profile draft');
const work1=restoredWork.conversations.find(s=>s.sessionId===s1.sessionId).workState;
check(work1.draft==='session draft' && work1.autoCompact && work1.threshold===85 && work1.compactionBlocked);
check(work1.queue[0].text==='next' && !('editing' in work1.queue[0]));
check(restoredWork.conversations.find(s=>s.sessionId===s2.sessionId).workState.autoCompact===false);
await call(route+'/select-session','POST',{connect:true,sessionId:s2.sessionId});
await assert.rejects(call(route+'/model','POST',{sessionId:s2.sessionId,value:'invalid'}),/可用列表/);checks++;
const model=await call(route+'/model','POST',{sessionId:s2.sessionId,value:'test-model'}); check(model.session.configOptions[0].currentValue==='test-model');
check((await call(route+'/usage','POST',{})).usage.usageBreakdowns[0].used===125.5);
check((await call(route+'/compact','POST',{sessionId:s2.sessionId})).status==='completed');
await fs.writeFile(path.join(a.home,'compact-mode'),'failure');
check((await call(route+'/compact','POST',{sessionId:s2.sessionId})).status==='failed');
await fs.writeFile(path.join(a.home,'compact-mode'),'event');
check((await call(route+'/compact','POST',{sessionId:s2.sessionId})).status==='completed');
const compactJob = { async: true, jobId: 'integration-compaction', sessionId: s2.sessionId };
check((await call(route+'/compact','POST',compactJob)).status==='running');
check((await call(route+'/compact','POST',compactJob)).jobId===compactJob.jobId);
let compactOutcome;
for(let attempt=0;attempt<30;attempt++) {
  compactOutcome=await call(route+'/compact?'+new URLSearchParams({sessionId:s2.sessionId,jobId:compactJob.jobId}));
  if(compactOutcome.status!=='running')break;
  await new Promise(resolve=>setTimeout(resolve,10));
}
check(compactOutcome.status==='completed');
await assert.rejects(call(route+'/compact?'+new URLSearchParams({sessionId:s1.sessionId,jobId:compactJob.jobId})),/不存在/);checks++;
await fs.rm(path.join(a.home,'compact-mode'));
check((await call(route+'/select-session','POST',{connect:true,sessionId:s1.sessionId})).session.configOptions[0].currentValue==='test-model');
await call(route+'/select-session','POST',{connect:true,sessionId:s2.sessionId});
check(s1.session.cwd!==s2.session.cwd && s1.session.cwd.startsWith(path.join(a.cwd,'projects')+path.sep));
check((await fs.stat(s1.session.cwd)).isDirectory());
check(s1.session.receivedCwd===s1.session.cwd && s1.session.processCwd===a.cwd);
check(s1.session.receivedMeta?.kiro?.policyPreset?.[0]==='allow-all' && s1.session.receivedMeta?.kiro?.modelId==='test-model');
const customDir = path.join(dir, "project with ' quote"); await fs.mkdir(customDir);
const custom = await call(route+'/sessions','POST',{cwd:customDir});
check(custom.session.cwd===customDir && custom.session.receivedCwd===customDir);
await assert.rejects(call(route+'/sessions','POST',{cwd:'/missing-session-directory'}),/工作目录不存在/); checks++;
check((await call('state')).instances[0].conversations.length===3);
await call(route+'/archive-session','POST',{});
check((await fs.stat(customDir)).isDirectory());
await call(route+'/resume-session','POST',{sessionId:s1.sessionId});
await call(route+'/select-session','POST',{connect:true,sessionId:s1.sessionId});
await call(route+'/prompt','POST',{sessionId:s1.sessionId,text:'hello'});
const history=await call(route+'/select-session','POST',{connect:true,sessionId:s1.sessionId});check(history.events.length===2);
check((await call('state')).instances.find(x=>x.id===b.id).conversations.length===0);
const cancelling = call(route+'/prompt','POST',{sessionId:s1.sessionId,text:'WAIT_CANCEL'});
await new Promise(resolve=>setTimeout(resolve,100));
check((await call(route+'/cancel','POST',{sessionId:s1.sessionId})).requested===true);
check((await cancelling).result.stopReason==='cancelled');
check((await call(route+'/prompt','POST',{sessionId:s1.sessionId,text:'continue after cancel'})).result.stopReason==='end_turn');

const start=Date.now();await call(route+'/archive-session','POST',{});check(Date.now()-start<1000);
check((await call('state')).instances[0].status==='running');
await call(route+'/select-session','POST',{connect:true,sessionId:s2.sessionId});
await assert.rejects(call(route+'/prompt','POST',{sessionId:s2.sessionId,text:'CRASH'}),/已退出/);check(Date.now()-start<2000);
for(const [uri,method,password] of [
 ['ss://'+Buffer.from('aes-256-gcm:secret').toString('base64')+'@example.com:443','aes-256-gcm','secret'],
 ['ss://'+Buffer.from('aes-128-gcm:pass@example.com:8080').toString('base64'),'aes-128-gcm','pass'],
 ['hy2://user:password@example.com:443?sni=test.example',null,'user:password']]){
 await call(route,'PATCH',{proxyUri:uri});await call(route+'/start','POST',{});
 const config=JSON.parse(await fs.readFile(path.join(dir,'profiles',a.id,'sing-box.json')));
 check(config.outbounds[0].password===password);if(method)check(config.outbounds[0].method===method);
 await call(route+'/login','POST',{provider:'builder'});
 const env=await readLoginEnv(a.home);check(env.HTTP_PROXY?.startsWith('http://127.0.0.1:'));
 await call(route+'/stop','POST',{});await new Promise(r=>setTimeout(r,100));
}
await call(route+'/login','POST',{provider:'builder'});
await call(route+'/login-cancel','POST',{});
check((await call('state')).instances.find(x=>x.id===a.id).status==='stopped');
await call(route+'/login-cancel','POST',{});
check((await call('state')).instances.find(x=>x.id===a.id).status==='stopped');
await assert.rejects(call(route,'PATCH',{proxyUri:'ss://invalid'}));checks++;
const beforeProxy=JSON.parse(await fs.readFile(path.join(dir,'instances.json'))).find(x=>x.id===a.id).proxyUri;
await assert.rejects(call(route,'PATCH',{proxyUri:'hy2://secret@rejected.example'}),/校验失败/);checks++;
check(JSON.parse(await fs.readFile(path.join(dir,'instances.json'))).find(x=>x.id===a.id).proxyUri===beforeProxy);
await assert.rejects(call(route,'PATCH',{cwd:'/this-does-not-exist'}));checks++;
server.kill();await once(server,'exit');await boot();
const state=await call('state');check(state.instances.length===2);check(state.instances[0].proxyConfigured);check(state.instances[0].conversations.every(s=>s.disconnected));
// Durable history, replay after server restart, close and permanent deletion.
await call(route,'PATCH',{proxyEnabled:false});
await assert.rejects(call(route+'/start','POST',{}), /禁止直连/); checks++;
await assert.rejects(call(route+'/proxy-exit'), /禁止直连/); checks++;
await call(route,'PATCH',{proxyUri:''});
await call(route+'/start','POST',{});
const durable=await call(route+'/sessions','POST',{});
await call(route+'/prompt','POST',{sessionId:durable.sessionId,text:'persisted prompt'});
await call(route+'/archive-session','POST',{});
check((await call(route+'/history')).sessions.some(s=>s.sessionId===durable.sessionId));
server.kill();await once(server,'exit');await boot();await call(route+'/start','POST',{});
const restored=await call(route+'/resume-session','POST',{sessionId:durable.sessionId});
check(restored.events.length===2 && restored.events[0].update.content.text==='persisted prompt');
check(restored.session.cwd===durable.session.cwd);
check(!(await call(route+'/history')).sessions.some(s=>s.sessionId===durable.sessionId));
await call(route+'/archive-session','POST',{sessionId:durable.sessionId});
check((await call(route+'/history')).sessions.find(s=>s.sessionId===durable.sessionId).canCleanWorkspace);
await removeSession(route,{sessionId:durable.sessionId,cleanWorkspace:true});
check(!(await call(route+'/history')).sessions.some(s=>s.sessionId===durable.sessionId));
await assert.rejects(fs.stat(durable.session.cwd),/ENOENT/);checks++;
await assert.rejects(call(route+'/resume-session','POST',{sessionId:durable.sessionId}),/不存在或已删除/);checks++;
// /clear creates a new conversation in the same project, not a new directory.
const project = await call(route+'/sessions','POST',{});
await fs.writeFile(path.join(project.session.cwd, 'shared.txt'), 'shared');
const cleared = await call(route+'/clear','POST',{});
check(cleared.sessionId !== project.sessionId && cleared.session.cwd === project.session.cwd);
check(!(await call(route+'/history')).sessions.some(s => s.sessionId === project.sessionId)); // clear deletes the old conversation instead of archiving it
const freshClear = await call(route+'/select-session','POST',{sessionId:cleared.sessionId,connect:false});
check(freshClear.events.length === 0);
await removeSession(route,{sessionId:cleared.sessionId,cleanWorkspace:true});
await assert.rejects(fs.stat(cleared.session.cwd), /ENOENT/);checks++;
const external=await call(route+'/sessions','POST',{cwd:customDir});
await fs.writeFile(path.join(customDir,'keep.txt'),'keep');
await assert.rejects(removeSession(route,{sessionId:external.sessionId,cleanWorkspace:true}), /外部目录禁止删除/);checks++;
check((await call(route+'/history')).sessions.some(s=>s.sessionId===external.sessionId));
await removeSession(route,{sessionId:external.sessionId});
check(await fs.readFile(path.join(customDir,'keep.txt'),'utf8')==='keep');
// Permission follows the physical file area, not a registry entry.
const registryFile = path.join(dir, 'session-workspaces.json');
const registryData = JSON.parse(await fs.readFile(registryFile, 'utf8'));
const unregisteredDir = path.join(dir, 'workspace', 'projects', 'manual', 'nested');
await fs.mkdir(unregisteredDir, {recursive:true});
const unregistered = await call(route+'/sessions','POST',{cwd:unregisteredDir});
await call(route+'/archive-session','POST',{sessionId:unregistered.sessionId});
check((await call(route+'/history')).sessions.find(s=>s.sessionId===unregistered.sessionId).canCleanWorkspace);
await removeSession(route,{sessionId:unregistered.sessionId,cleanWorkspace:true});
check(!(await fs.stat(unregisteredDir).catch(()=>null)));
const forged = await call(route+'/sessions','POST',{cwd:customDir});
registryData[forged.sessionId] = customDir;
await fs.writeFile(registryFile, JSON.stringify(registryData));
await call(route+'/archive-session','POST',{sessionId:forged.sessionId});
check(!(await call(route+'/history')).sessions.find(s=>s.sessionId===forged.sessionId).canCleanWorkspace);
await assert.rejects(removeSession(route,{sessionId:forged.sessionId,cleanWorkspace:true}), /禁止删除/);checks++;
check(await fs.readFile(path.join(customDir,'keep.txt'),'utf8')==='keep');
await removeSession(route,{sessionId:forged.sessionId});
const prefixDir = path.join(dir, 'workspace', 'projects-outside');
await fs.mkdir(prefixDir);
const prefixSession = await call(route+'/sessions','POST',{cwd:prefixDir});
await assert.rejects(removeSession(route,{sessionId:prefixSession.sessionId,cleanWorkspace:true}), /禁止删除/);checks++;
check((await fs.stat(prefixDir)).isDirectory());
await removeSession(route,{sessionId:prefixSession.sessionId});
const shared=await call(route+'/sessions','POST',{});
const borrower=await call(route+'/sessions','POST',{cwd:shared.session.cwd});
const protectedResult=await removeSession(route,{sessionId:shared.sessionId,cleanWorkspace:true});
check(Boolean(protectedResult.warning) && !protectedResult.workspaceCleaned);
check((await fs.stat(shared.session.cwd)).isDirectory());
await removeSession(route,{sessionId:borrower.sessionId});
const linked=await call(route+'/sessions','POST',{});
await fs.rmdir(linked.session.cwd);await fs.symlink(customDir,linked.session.cwd);
await assert.rejects(removeSession(route,{sessionId:linked.sessionId,cleanWorkspace:true}), /禁止删除/);checks++;
check((await call(route+'/history')).sessions.some(s=>s.sessionId===linked.sessionId));
check(await fs.readFile(path.join(customDir,'keep.txt'),'utf8')==='keep');
await call(route+'/resume-session','POST',{sessionId:linked.sessionId});
await call(route+'/select-session','POST',{connect:true,sessionId:linked.sessionId});
await call(route+'/model','POST',{sessionId:linked.sessionId,value:'test-model'});
const preservedSessionId = (await call('state')).instances.find(x=>x.id===a.id).sessionId;
await call(route+'/work-state','PATCH',{sessionId:preservedSessionId,value:{autoCompact:true,threshold:73}});
const beforeDisconnect = (await call('state')).instances.find(x=>x.id===a.id);
await call(route+'/stop','POST',{});
const disconnected = (await call('state')).instances.find(x=>x.id===a.id);
check(disconnected.conversations.length===beforeDisconnect.conversations.length);
check(disconnected.sessionId===beforeDisconnect.sessionId);
await call(route+'/start','POST',{});
if (disconnected.sessionId) {
 const restored = await call(route+'/select-session','POST',{connect:true,sessionId:disconnected.sessionId});
 check(restored.sessionId===disconnected.sessionId);
 check(!restored.disconnected);
 check(restored.session.configOptions.find(o=>o.id==='model').currentValue==='test-model');
 check(restored.workState.autoCompact===true && restored.workState.threshold===73);
 check((await call(route+'/prompt','POST',{sessionId:restored.sessionId,text:'continue restored history'})).result.stopReason==='end_turn');
}
await call(route+'/stop','POST',{});
if(process.env.FOX_PLAYWRIGHT_PATH){
 const {chromium}=await import(process.env.FOX_PLAYWRIGHT_PATH);
 const browser=await chromium.launch({headless:true});
 try {
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.locator('.instance-item').first().click();
 await page.locator('#new-chat').waitFor({state:'visible'});
 await page.waitForFunction(()=>!document.querySelector('#new-chat').disabled);
 await page.evaluate(() => {
   const original = EventSource.prototype.addEventListener;
   EventSource.prototype.addEventListener = function(type, listener, options) {
     return original.call(this, type, event => { if (!window.dropSessionEvents || !['conversations','status'].includes(type)) listener(event); }, options);
   };
 });
 // Reconnect so the event interception also covers the existing profile.
 await page.locator('.instance-item').first().click();
 await page.evaluate(()=>{window.dropSessionEvents=true;});
 await page.route('**/api/instances/*/sessions', async route => { const response = await route.fetch(); await new Promise(resolve=>setTimeout(resolve,600)); await route.fulfill({response}); });
 await page.locator('#new-chat').click();await page.locator('#session-create').click();
 check(await page.locator('#session-create').innerText()==='创建中…');
 check(await page.locator('#session-create').isDisabled());
 await page.locator('#session-modal').waitFor({state:'hidden'});
 check(await page.locator('.session-item').count()===1);
 check(await page.locator('#active-session-title').innerText()!=='未选择会话');
 await page.unroute('**/api/instances/*/sessions');
 await page.evaluate(()=>{window.dropSessionEvents=false;});
 await page.waitForFunction(()=>!document.querySelector('#prompt-input').disabled);
 await page.locator('#prompt-input').fill('/model');await page.locator('#send-button').click();check((await page.locator('[data-model="test-model"]').innerText()).includes('0.25×'));check((await page.locator('[data-model="auto"]').innerText()).includes('倍率未知'));await page.locator('[data-model="test-model"]').click();await page.locator('#model-modal').waitFor({state:'hidden'});
 check(await page.locator('#current-model').innerText()==='Test Model · 0.25×');
 check((await call('instances/'+a.id+'/select-session','POST',{connect:true,sessionId:(await call('state')).instances[0].sessionId})).session.configOptions[0].currentValue==='test-model');
 await page.locator('#compact-button').click();await page.waitForFunction(()=>!document.querySelector('#send-button').disabled);check(await page.getByText('上下文已压缩',{exact:true}).isVisible());await page.reload();await page.waitForFunction(()=>!document.querySelector('#prompt-input').disabled);
 await page.waitForFunction(()=>document.querySelector('#credit-usage').textContent==='剩余积分 874.5');check(true);
 await page.waitForFunction(()=>document.querySelector('#context-usage').textContent==='上下文 1.0%');check(true);
 await page.locator('#prompt-input').fill('USAGE');await page.locator('#send-button').click();await page.waitForFunction(()=>!document.querySelector('#send-button').disabled);
 check(await page.locator('#context-usage').innerText()==='上下文 42.8%');
 await page.reload();await page.waitForFunction(()=>document.querySelector('#context-usage').textContent==='上下文 42.8%');check(true);
 await page.locator('#prompt-input').fill('/clear');await page.locator('#send-button').click();await page.waitForFunction(()=>!document.querySelector('#send-button').disabled);
 await page.waitForFunction(()=>document.querySelector('#context-usage').textContent==='上下文 1.0%');check(true);
 await page.locator('#session-list .session-item').last().click();await page.locator('#end-chat').click();
 await page.locator('#session-list .session-item').first().click();await page.waitForFunction(()=>!document.querySelector('#prompt-input').disabled);
 for(let i=0;i<2;i++){await page.locator('#prompt-input').fill('repeat');await page.locator('#send-button').click();await page.waitForFunction(()=>!document.querySelector('#send-button').disabled);}
 await page.waitForFunction(()=>document.querySelectorAll('.message.assistant').length===3);
 check(await page.locator('.message.user').count()===3);
 await page.locator('#runtime-open').click();
 await page.waitForFunction(() => document.querySelectorAll('.runtime-row').length === 2);
 check(await page.locator('[data-install="sing-box"]').innerText() === '安装');
 await page.locator('#runtime-close').click();
 await page.locator('#new-chat').click();await page.locator('#session-cwd').fill(customDir);await page.locator('#session-create').click();await page.waitForFunction(()=>document.querySelectorAll('.session-item').length===2);
 await page.locator('.directory-menu > summary').click();
 check(await page.locator('#cwd-label').innerText()===customDir);check(await page.locator('#session-directory-shortcut').getAttribute('title')===customDir);
 await page.evaluate(()=>{ window.copied=''; document.execCommand=()=>{window.copied=document.querySelector('textarea:last-of-type').value;return true;}; });
 // Use clipboard mock in secure localhost browser.
 await page.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}},configurable:true});});
 await page.locator('#copy-cli').click();
 await page.waitForFunction(() => window.copied?.startsWith('cd -- '));
 const command=await page.evaluate(()=>window.copied);
 check(command.startsWith('cd -- ') && command.includes('HOME=') && command.includes("'\\''"));
 await page.locator('.session-item').first().click();await page.waitForFunction(()=>document.querySelectorAll('.message.assistant').length===3);
 check(await page.locator('.message.user').count()===3);
 await page.locator('#end-chat').click();await page.waitForFunction(()=>document.querySelectorAll('.session-item').length===1);
 check(await page.locator('#status-chip').innerText()==='已连接');
 await page.locator('.session-item').first().click();await page.waitForFunction(()=>!document.querySelector('#prompt-input').disabled);
 await page.locator('#prompt-input').fill('UPDATE_MODELS');await page.locator('#send-button').click();await page.waitForFunction(()=>!document.querySelector('#send-button').disabled);
 await page.locator('#prompt-input').fill('/model');await page.locator('#send-button').click();check(await page.locator('#current-model').innerText()==='Dynamic Model · 1.3×');check(await page.locator('[data-model="dynamic"]').isVisible());check(await page.locator('[data-model="auto"]').count()===0);await page.locator('#model-close').click();
 await page.reload();await page.waitForFunction(()=>!document.querySelector('#prompt-input').disabled);await page.locator('#prompt-input').fill('/model');await page.locator('#send-button').click();check(await page.locator('#current-model').innerText()==='Dynamic Model · 1.3×');check(await page.locator('[data-model="dynamic"]').isVisible());await page.locator('#model-close').click();
 await page.locator('#new-chat').click();await page.locator('#session-create').click();await page.waitForFunction(()=>!document.querySelector('#prompt-input').disabled);
 const uiSession=(await call('state')).instances[0].sessionId;
 await page.locator('#prompt-input').fill('resume browser test');await page.locator('#send-button').click();await page.waitForFunction(()=>!document.querySelector('#send-button').disabled);
 await page.locator('#end-chat').click();await page.waitForFunction(()=>document.querySelector('#prompt-input').disabled);
 await page.locator('#history-open').click();await page.locator(`[data-resume="${uiSession}"]`).click();await page.locator('#history-modal').waitFor({state:'hidden'});
 check(await page.getByText('resume browser test',{exact:true}).isVisible());
 await page.locator('#delete-chat').click();await page.locator('#delete-session-modal').waitFor({state:'visible'});
 check(await page.locator('#cleanup-label').isVisible());await page.locator('#cleanup-workspace').check();await page.locator('#delete-session-confirm').click();await page.locator('#delete-session-modal').waitFor({state:'hidden'});
 check(!(await call(route+'/history')).sessions.some(s=>s.sessionId===uiSession));
 await page.setViewportSize({width:390,height:844});check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 const countBeforeCreate=(await call('state')).instances.length;
 await page.locator('#add-instance').click();await page.locator('#field-import').fill('/missing-ui-import');
 await page.locator('#modal-save').click();await page.locator('#modal-error:not(.hidden)').waitFor();
 check((await call('state')).instances.length===countBeforeCreate);
 check(await page.locator('#modal-error').innerText()!=='' && await page.locator('#modal').isVisible());
 await page.locator('#field-import').fill('');
 let followupStateRequests=0;
 await page.route('**/api/state', route=>{followupStateRequests++;return route.abort();});
 await page.evaluate(()=>Promise.all([document.querySelector('#modal-save').onclick(),document.querySelector('#modal-save').onclick()]));
 check(followupStateRequests===0);
 check(await page.locator('#modal').isHidden());
 check(await page.locator('.instance-item').count()===countBeforeCreate+1);
 await page.unroute('**/api/state');
 check((await call('state')).instances.length===countBeforeCreate+1);
 await page.locator('#edit-instance').click();
 check(await page.locator('#modal-delete').isVisible());
 page.once('dialog', dialog => dialog.dismiss());await page.locator('#modal-delete').click();
 check((await call('state')).instances.length===countBeforeCreate+1);
 page.once('dialog', dialog => dialog.accept());await page.locator('#modal-delete').click();
 await page.waitForFunction(()=>document.querySelector('#modal').classList.contains('hidden'));
 check((await call('state')).instances.length===countBeforeCreate);
 check(await page.locator('.instance-item.active').count()===1);
 check(errors.length===0);console.log('BROWSER PASS: create, repeated prompts, session switch/replay/end, mobile width; no JS runtime errors');
 } finally {await browser.close();}
}
const source = path.join(dir, 'existing-user');
await fs.mkdir(path.join(source, '.kiro'), {recursive:true});
await fs.mkdir(path.join(source, '.local/share/kiro-cli'), {recursive:true});
await fs.writeFile(path.join(source, '.kiro/settings.json'), '{"imported":true}');
await fs.writeFile(path.join(source, '.local/share/kiro-cli/data.sqlite3'), 'test-auth-placeholder');
for (const entry of ['.kiro/sessions/old.json', '.kiro/session-index/old.jsonl', '.kiro/logs/old.log', '.kiro/memories/old.db', '.local/share/kiro-cli/run/cli', '.local/share/kiro-cli/kas/bundle', '.local/share/kiro-cli/node']) {
 await fs.mkdir(path.dirname(path.join(source, entry)), {recursive:true});
 await fs.writeFile(path.join(source, entry), 'excluded');
}
await fs.mkdir(path.join(source, '.kiro/agents'), {recursive:true});
await fs.writeFile(path.join(source, '.kiro/agents/custom.json'), '{}');
const imported = (await call('instances','POST',{name:'Imported',importPath:source,kiroPath:mock})).instance;
check(imported.cwd===path.join(dir,'workspace'));
check((await fs.stat(imported.cwd)).isDirectory());
check(await fs.readFile(path.join(dir,'profiles',imported.id,'.kiro/settings.json'),'utf8')==='{"imported":true}');
check(await fs.readFile(path.join(dir,'profiles',imported.id,'.local/share/kiro-cli/data.sqlite3'),'utf8')==='test-auth-placeholder');
for (const entry of ['.kiro/sessions', '.kiro/session-index', '.kiro/logs', '.kiro/memories', '.local/share/kiro-cli/run', '.local/share/kiro-cli/kas', '.local/share/kiro-cli/node']) {
 check(!(await fs.stat(path.join(imported.home, entry)).catch(() => null)));
}
check(await fs.readFile(path.join(imported.home, '.kiro/agents/custom.json'), 'utf8') === '{}');
await call(`instances/${imported.id}/login`,'POST',{});
const importedEnv=await readLoginEnv(imported.home);
check(importedEnv.HOME.startsWith(imported.home+path.sep+'.login-') && importedEnv.KIRO_HOME===path.join(importedEnv.HOME,'.kiro'));
const { DatabaseSync } = await import('node:sqlite');
const authProfile = await create('Auth isolation');
const authPath = path.join(authProfile.home,'.local/share/kiro-cli/data.sqlite3');
await fs.mkdir(path.dirname(authPath),{recursive:true});
const authDb = new DatabaseSync(authPath);
authDb.exec("CREATE TABLE auth_kv(key TEXT PRIMARY KEY,value TEXT); INSERT INTO auth_kv VALUES ('token','old-token')");
authDb.close();
const token = () => { const db = new DatabaseSync(authPath, { readOnly: true }); try { return db.prepare('SELECT value FROM auth_kv WHERE key=?').get('token').value; } finally { db.close(); } };
await call(`instances/${authProfile.id}/login`,'POST',{});
check(token()==='old-token');
await call(`instances/${authProfile.id}/login-cancel`,'POST',{});
await new Promise(r=>setTimeout(r,400)); check(token()==='old-token');
await call(`instances/${authProfile.id}/login`,'POST',{});
check(token()==='old-token');
await new Promise(r=>setTimeout(r,600)); check(token()==='new-token');
check(!(await fs.readdir(authProfile.home)).some(n=>n.startsWith('.login-')));
const beforeInvalid = (await call('state')).instances.length;
await assert.rejects(call('instances','POST',{importPath:'/missing-kiro-source'}), /导入目录不存在/);checks++;
check((await call('state')).instances.length===beforeInvalid);
const fromKiro = (await call('instances','POST',{name:'From .kiro',importPath:path.join(source,'.kiro'),kiroPath:mock})).instance;
check(await fs.readFile(path.join(fromKiro.home,'.local/share/kiro-cli/data.sqlite3'),'utf8')==='test-auth-placeholder');
await call(`instances/${b.id}/start`, 'POST', {});
await call(`instances/${b.id}`, 'PATCH', {importPath:path.join(source,'.kiro')});
check((await call('state')).instances.find(x => x.id === b.id).status === 'stopped');
check(await fs.readFile(path.join(b.home,'.local/share/kiro-cli/data.sqlite3'),'utf8')==='test-auth-placeholder');
await assert.rejects(call(`instances/${b.id}`, 'PATCH', {importPath:'/missing-again'}));checks++;
check(await fs.readFile(path.join(b.home,'.local/share/kiro-cli/data.sqlite3'),'utf8')==='test-auth-placeholder');

await call(route+'/start','POST',{});
const deleteSession = await call(route+'/sessions','POST',{cwd:customDir});
await call(route+'/open-directory','POST',{target:'session',sessionId:deleteSession.sessionId});
await new Promise(r=>setTimeout(r,150));
check((await fs.readFile(path.join(dir,'opened-directory'),'utf8')).includes(path.basename(customDir)));
await assert.rejects(call(route+'/open-directory','POST',{target:'session',sessionId:'missing'})); checks++;
await call(route+'/open-directory','POST',{target:'workspace'});
await new Promise(r=>setTimeout(r,150));
check((await fs.readFile(path.join(dir,'opened-directory'),'utf8')).endsWith('workspace'));
await call(route,'DELETE');
check(!(await fs.stat(a.home).catch(()=>null)));
check((await fs.stat(customDir)).isDirectory());
check((await fs.stat(source)).isDirectory());
check(!(await call('state')).instances.some(i=>i.id===a.id));
check(!JSON.parse(await fs.readFile(path.join(dir,'instances.json'),'utf8')).some(i=>i.id===a.id));
await assert.rejects(call(route+'/start','POST',{}), /不存在/); checks++;

const orphan = path.join(dir, 'profiles', 'orphan-test');
await fs.mkdir(path.join(orphan, 'workspace'), {recursive:true});
await fs.writeFile(path.join(orphan, 'workspace', 'leftover'), 'old');
await fs.symlink(source, path.join(dir, 'profiles', 'orphan-link'));
const cleanup = await call('cleanup', 'POST', {});
check(cleanup.cleaned >= 2 && cleanup.errors.length === 0);
check(!(await fs.lstat(orphan).catch(()=>null)));
check(!(await fs.lstat(path.join(dir,'profiles','orphan-link')).catch(()=>null)));
check((await fs.stat(source)).isDirectory());
check((await fs.stat(b.home)).isDirectory());
check((await fs.stat(customDir)).isDirectory());
check((await call('cleanup','POST',{})).cleaned === 0);

// Deletion must not require optional session/list support.
const noList = await create('No list');
await fs.writeFile(path.join(noList.home, 'no-list'), '1');
const noListRoute = `instances/${noList.id}`;
await call(noListRoute+'/start','POST',{});
const noListSession = await call(noListRoute+'/sessions','POST',{});
check((await call('state')).instances.find(i=>i.id===noList.id).conversations[0].canCleanWorkspace);
const deletedNoList = await removeSession(noListRoute,{sessionId:noListSession.sessionId,cleanWorkspace:true});
check(deletedNoList.ok && deletedNoList.workspaceCleaned && !deletedNoList.warning);
check((await call('state')).instances.find(i=>i.id===noList.id).conversations.length===0);
check(!(await fs.stat(noListSession.session.cwd).catch(()=>null)));
await call(noListRoute,'DELETE');

if (process.platform === 'linux') {
  const toolPath = path.join(dir, 'studio-tool');
  await fs.mkdir(toolPath);
  await fs.writeFile(path.join(toolPath, 'CONTRACT.md'), '# Video Studio fixture');
  const { tool } = await call('tools', 'POST', { path: toolPath, name: 'Video Studio' });
  const media = await create('Durable media');
  const mediaRoute = `instances/${media.id}`;
  const { sessionId: sid } = await call(mediaRoute + '/sessions', 'POST', {});
  const foreign = await call(mediaRoute + '/sessions', 'POST', {});
  const list = sessionId => call(`${mediaRoute}/background-task?sessionId=${encodeURIComponent(sessionId)}`);
  const declaration = {
    requestId: randomUUID(), toolId: tool.id, kind: 'preview', title: 'Scoped preview',
    command: process.execPath, args: ['-e', 'console.log("ready"); setTimeout(() => {}, 20000)'],
  };
  const prompt = () => call(mediaRoute + '/prompt', 'POST', { sessionId: sid, text: 'FOX_DURABLE_TEST ' + JSON.stringify(declaration) });
  await assert.rejects(prompt(), /missing scoped launcher/);
  await call(mediaRoute + '/work-state', 'PATCH', { sessionId: sid, value: { mounts: { selectedTools: [tool.id] } } });
  await prompt();
  const { tasks: [job] } = await list(sid);
  check(job.durable && job.title === 'Scoped preview' && (await list(foreign.sessionId)).tasks.length === 0);
  await call(mediaRoute + '/stop', 'POST', {});
  check((await list(sid)).tasks[0].toolCallId === job.toolCallId);
  await assert.rejects(call(mediaRoute + '/archive-session', 'POST', { sessionId: sid }), /跨退出后台任务/);
  await assert.rejects(call(mediaRoute, 'DELETE'), /跨退出后台任务/);
  const shutdown = await call('background-work/prepare-shutdown', 'POST', {});
  check(shutdown.remaining === 0 && (await list(sid)).tasks[0].status === 'stopped');
}
console.log('PASS:',checks,'assertions; profile isolation, sessions, streaming history, crash recovery, SS/hy2 configs, login proxy, validation, restart persistence');
}finally{if(server?.exitCode===null){server.kill();await once(server,'exit');}await fs.rm(dir,{recursive:true,force:true});}
