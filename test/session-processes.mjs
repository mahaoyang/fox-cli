import assert from 'node:assert/strict';
import { configureAntigravitySessions } from '../server/infrastructure/providers/antigravity.mjs';
import { createSessionRecovery } from '../server/application/connections/session-recovery.mjs';
import { createProviderSessionProtocol } from '../server/infrastructure/providers/session-protocol.mjs';
import { spawn } from 'node:child_process';
import { createAcpTransport } from '../server/bootstrap/acp.mjs';
import { createSessionProcesses } from '../server/infrastructure/processes/sessions.mjs';

// Match the measured Kiro behavior: independent in-flight ACP requests.
const fixture = `
const rl = require('readline').createInterface({input:process.stdin});
let seq=0; const prompts=new Map(), permissions=new Map();
const send=(id,result)=>console.log(JSON.stringify({id,result}));
rl.on('line',async line=>{
 const q=JSON.parse(line), sid=q.params?.sessionId;
 if(q.result){ const original=permissions.get(q.id); if(original) send(original,{outcome:q.result.outcome}); return; }
 if(q.method==='initialize' && process.env.AGY_MOCK) return send(q.id,{pid:process.pid,protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}});
 if(q.method==='session/resume'){
  if(process.env.AGY_MOCK==='hang') return;
  const configOptions = [{id:'mode',currentValue:'default'}];
  if(process.env.AGY_MOCK==='ok') configOptions.push({id:'model',currentValue:'neon'}, {id:'thought_level',type:'select',category:'thought_level',currentValue:'high',options:[{value:'medium'}]});
  return send(q.id,{sessionId:sid,pid:process.pid,resumed:true,configOptions});
 }
 if(q.method==='session/set_config_option' && q.params.configId==='thought_level') return send(q.id,{configOptions:[{id:'model',currentValue:'neon'},{id:'thought_level',type:'select',category:'thought_level',currentValue:q.params.value}]});
 if(q.method==='crash') return process.exit(3);
 if(q.method==='session/cancel'){const p=prompts.get(sid); if(p){clearTimeout(p.timer);send(p.id,{stopReason:'cancelled'});prompts.delete(sid);} return;}
 if(q.method==='session/prompt' && q.params.simulate503) {console.log(JSON.stringify({id:q.id,error:{code:-32603,message:'UNAVAILABLE (code 503)'}}));return;}
 if(q.method==='session/prompt'){const timer=setTimeout(()=>{prompts.delete(sid);send(q.id,{stopReason:'end_turn'});},400);prompts.set(sid,{id:q.id,timer});return;}
 if(q.method==='permission'){permissions.set(7,q.id);console.log(JSON.stringify({id:7,method:'session/request_permission',params:{sessionId:sid}}));return;}
 if(q.method==='fail') {console.log(JSON.stringify({id:q.id,error:{message:'test failure'}}));return;}
 if(q.method==='session/load') await new Promise(r=>setTimeout(r,25));
 send(q.id,q.method==='session/new'?{sessionId:'s'+(++seq),pid:process.pid}:q.method==='session/load'?{sessionId:sid,pid:process.pid}:q.method==='session/set_config_option'?{configOptions:[{id:'model',currentValue:q.params.value}]}:{pid:process.pid});
});`;
const children = [], retired = [], packets = [];
function makePool(options = {}) {
 return createSessionProcesses({
  spawn: () => { const child = spawn(process.execPath, ['-e', fixture], { stdio: ['pipe', 'pipe', 'ignore'] }); children.push(child); return child; },
  ...options, initialize: {}, dispatch: packet => packets.push(packet), retired: sid => retired.push(sid), log() {},
 });
}
const pool = makePool(), other = makePool();
try {
 const initialized = await pool.call('initialize');
 const first = await pool.call('session/new');
 let completed = false;
 const reply = pool.call('session/prompt', {sessionId:first.sessionId}).then(result => {completed=true; return result;});
 const second = await pool.call('session/new');
 assert.equal(first.pid,initialized.pid);
 assert.equal(second.pid,first.pid,'same account shares process');
 assert.equal(children.length,1);
 await pool.call('session/set_config_option',{sessionId:second.sessionId,value:'qwen'});
 assert.equal(completed,false,'creation and settings do not wait for another prompt');
 const secondReply=pool.call('session/prompt',{sessionId:second.sessionId});
 await pool.call('session/cancel',{sessionId:first.sessionId});
 assert.equal((await reply).stopReason,'cancelled');
 assert.equal((await secondReply).stopReason,'end_turn','cancel affects only its session');
 assert.equal((await pool.call('session/load',{sessionId:second.sessionId})).configOptions[0].currentValue,'qwen');
 await assert.rejects(pool.call('fail',{sessionId:first.sessionId}),/test failure/);
 assert.equal((await pool.call('session/load',{sessionId:second.sessionId})).pid,first.pid,'request failure keeps sibling alive');
 // Exercise cancellation through the transport with no CLI cancel reply.
 const transport = createAcpTransport({ acpProcesses: new Map([['profile', pool]]), pending: new Map() });
 const local = transport.rpc('profile', 'session/prompt', {sessionId:first.sessionId});
 const sibling = transport.rpc('profile', 'session/prompt', {sessionId:second.sessionId});
 await new Promise(resolve => setTimeout(resolve, 20));
 assert.equal(transport.settleCancelledPrompt('profile', first.sessionId), true);
 await assert.rejects(local, { code: 'result_unconfirmed' });
 assert.equal(transport.settleCancelledPrompt('profile', first.sessionId), false);
 assert.equal((await sibling).stopReason, 'end_turn', 'local settlement preserves sibling prompt');
 assert.equal((await pool.call('ping',{sessionId:first.sessionId})).pid,first.pid,'late prompt reply preserves process');
 const permission=pool.call('permission',{sessionId:second.sessionId});
 while(!packets.length) await new Promise(r=>setTimeout(r,5));
 assert.equal(packets[0].params.sessionId,second.sessionId);
 pool.answerPermission(packets[0].id,{outcome:'selected',optionId:'allow'});
 assert.equal((await permission).outcome.optionId,'allow');
 await pool.call('session/close',{sessionId:first.sessionId});
 await assert.rejects(pool.call('session/prompt',{sessionId:first.sessionId}),/回收/);
 assert.equal((await pool.call('ping',{sessionId:second.sessionId})).pid,first.pid,'closing sibling preserves process');
 const [loaded,duplicate]=await Promise.all([pool.call('session/load',{sessionId:'restored'}),pool.call('session/load',{sessionId:'restored'})]);
 assert.equal(loaded,duplicate,'concurrent loads share result');
 const separate=await other.call('session/new');
 assert.notEqual(separate.pid,first.pid,'different account managers isolate processes');
 const pending=pool.call('session/prompt',{sessionId:second.sessionId});
 const rejected=assert.rejects(pending,/退出/);
 await assert.rejects(pool.call('crash',{sessionId:'restored'}),/退出/);
 await rejected;
 assert.deepEqual(retired.sort(),[second.sessionId,'restored'].sort(),'crash retires all attached sessions');
 assert.equal((await other.call('ping',{sessionId:separate.sessionId})).pid,separate.pid);
 const recovered=await pool.call('session/load',{sessionId:second.sessionId});
 assert.notEqual(recovered.pid,first.pid,'load restarts failed shared process');
 assert.equal((await pool.call('session/new')).pid,recovered.pid);
 // agy holds an unfinished resume in the front process after the RPC times out.
 const fronts = [];
 const agy = makePool({
  isolateSessions:true, preferResume:true, rpcTimeoutMs:800,
  spawn() {
   const child = spawn(process.execPath, ['-e', fixture], {env:{...process.env,AGY_MOCK:fronts.length===0?'hang':'ok'}});
   fronts.push(child); children.push(child); return child;
  },
 });
 try {
  const init = await agy.call('initialize');
  const resume = () => agy.call('session/load',{sessionId:'stuck',skipHistory:true});
  const timeout = assert.rejects(resume(), /session\/resume 超时/);
  const live = await agy.call('session/new');
  assert.notEqual(live.pid,init.pid);
  await timeout;
  assert(fronts[0].killed);
  const [retry, duplicateRetry] = await Promise.all([resume(),resume()]);
  assert.equal(retry,duplicateRetry);
  assert(retry.resumed);
  assert.notEqual(retry.pid,init.pid);
  assert.equal(fronts.length,3);
  await assert.rejects(agy.call('session/prompt',{sessionId:'stuck',simulate503:true}),/503/);
  assert.equal((await resume()).pid,retry.pid,'a service error must not recycle a connected session');
  await agy.call('session/close',{sessionId:'stuck'});
  assert(fronts[2].killed);
  assert.equal((await agy.call('ping',{sessionId:live.sessionId})).pid,live.pid);
 } finally { agy.kill(); }
 // A successful resume can lack the entire model catalog during an AGY outage.
 const attempts = [];
 const recovery = makePool({
  isolateSessions:true, preferResume:true, rpcTimeoutMs:800,
  spawn() {
   const child = spawn(process.execPath, ['-e',fixture], {env:{...process.env,AGY_MOCK:['partial','partial','hang','ok'][attempts.length]}});
   attempts.push(child); children.push(child); return child;
  },
 });
 try {
  configureAntigravitySessions(recovery,{});
  const acpProcesses = new Map([['p',recovery]]);
  const providerSessions = createProviderSessionProtocol({rpc:(_id,method,params)=>recovery.call(method,params)});
  const {reconnectSession} = createSessionRecovery({acpProcesses,providerSessions,requireSessionCapability(){}});
  const configOptions = [{id:'model',currentValue:'neon'},{id:'thought_level',type:'select',category:'thought_level',currentValue:'medium'}];
  const events = [{update:{sessionUpdate:'user_message_chunk'}},{update:{sessionUpdate:'config_option_update',configOptions}}];
  const entry = {sessionId:'radar',disconnected:true,events,session:{configOptions},settings:{model:'neon',reasoningEffort:'medium'}};
  await assert.rejects(reconnectSession('p',entry), /未返回模型配置/);
  assert.equal(attempts.length,2);
  assert(attempts.every(child=>child.killed));
  assert.equal(entry.disconnected,true);
  assert.equal(entry.session.configOptions,configOptions);
  assert.equal(entry.events,events);
  // Previous versions overwrote both settings with blanks on a partial restore.
  entry.session.configOptions = [{id:'mode',currentValue:'default'}];
  entry.settings = {model:'',reasoningEffort:''};
  await Promise.all([reconnectSession('p',entry),reconnectSession('p',entry)]);
  assert.equal(attempts.length,4);
  assert(attempts[2].killed);
  assert.equal(entry.disconnected,undefined);
  assert.equal(entry.settings.model,'neon');
  assert.equal(entry.settings.reasoningEffort,'medium');
  assert.equal(entry.events,events);
 } finally { recovery.kill(); }
 const idle = makePool({idleMs:60});
 try {
  const a = await idle.call('session/new'), b = await idle.call('session/new');
  assert.equal((await idle.call('session/prompt',{sessionId:a.sessionId})).stopReason,'end_turn','idle sibling cannot reap active process');
  assert.equal((await idle.call('ping',{sessionId:b.sessionId})).pid,a.pid);
  const deadline=Date.now()+1500;
  while(children.at(-1).exitCode===null && children.at(-1).signalCode===null) {
   if(Date.now()>deadline) assert.fail('idle shared process was not reclaimed');
   await new Promise(r=>setTimeout(r,20));
  }
 } finally { idle.kill(); }
 console.log('PASS: account process sharing/isolation, parallel RPC, cancellation, permissions, close, load deduplication and crash recovery');
} finally {
 pool.kill(); other.kill();
 await Promise.all(children.map(child=>child.exitCode!==null||child.signalCode!==null?null:new Promise(resolve=>child.once('exit',resolve))));
}
