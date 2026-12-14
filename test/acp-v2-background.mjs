import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createSessionProcesses } from '../server/infrastructure/processes/sessions.mjs';
import { backgroundGuidance } from '../server/infrastructure/providers/background-guidance.mjs';
import { createProcessManager } from '../server/infrastructure/processes/manager.mjs';

const fixture = `
const { spawn } = require('node:child_process');
const rl = require('node:readline').createInterface({ input: process.stdin });
const send = msg => console.log(JSON.stringify(msg));
let terminal, sequence = 0;
rl.on('line', line => {
 const { id, method, params = {} } = JSON.parse(line);
 const sid = params.sessionId, reply = result => send({id,result});
 const update = update => send({method:'session/update',params:{sessionId:sid,update}});
 const state = (state, background = [], stopReason) => update({sessionUpdate:'state_update',state,background,stopReason});
 const background = () => terminal ? [{type:'terminal',terminalId:'preview'}] : [];
 if (method === 'initialize') {
   if (process.env.TEST_LEGACY) {
     if (params.protocolVersion === 2) return send({id,error:{code:-32602,message:'v1 only'}});
     return reply({protocolVersion:1});
   }
   return reply({protocolVersion:2, capabilities:{session:{systemPrompt:{}}}});
 }
 if (method === 'session/new') {
   if (!params.systemPrompt?.content[0]?.text.match(/background for ASR transcription.*bounded readiness/)) return send({id,error:{code:-32602,message:'missing policy'}});
   return reply({sessionId:'s'+process.pid, configOptions:[{configId:'model',type:'select'}]});
 }
 if (method === 'session/resume') {
   if (params.replayFrom?.type !== 'start') return send({id,error:{code:-32602,message:'missing replay'}});
   update({sessionUpdate:'agent_message',messageId:'old',content:[{type:'text',text:'history'}]});
   update({sessionUpdate:'replay_complete'});
   state('idle');
   return reply({sessionId:sid});
 }
 if (method === 'session/prompt') {
   const messageId = 'user'+(++sequence);
   const type = params.prompt?.[0]?.text;
   if (type === 'preview') {
     terminal = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], {stdio:'ignore'});

   }
   state('running', background());
   if (type === 'preview') update({sessionUpdate:'terminal_update',terminalId:'preview',command:'Remotion Studio'});
   if (type === 'held') {
     state('idle', background(), 'end_turn');
     state('running', background());
   }
   update({sessionUpdate:'user_message',messageId,content:params.prompt});
   const finish = () => state('idle',background(),'end_turn');
   if (type === 'early-idle') { finish(); return reply({messageId}); }
   reply({messageId});
   if (type !== 'wait' && type !== 'held') setTimeout(finish,120);
   return;
 }
 if (method === 'session/cancel') return state('idle',background(),'cancelled');
 if (method === 'more-background') {
   state('idle', [...background(), {type:'tool_call',toolCallId:'watch'}, {type:'subagent',sessionId:sid+'-child'}]);
   update({sessionUpdate:'tool_call_update',toolCallId:'watch',title:'Watcher',status:'paused'});
   update({sessionUpdate:'subagent_update',sessionId:sid+'-child',title:'Reviewer'});
   update({sessionUpdate:'state_update',state:'idle'});
   return reply({});
 }
 if (method === 'complete') {
   terminal.kill('SIGKILL'); terminal = undefined;
   update({sessionUpdate:'terminal_update',terminalId:'preview',exitStatus:{exitCode:0}});
   state('idle');
   state('running');
   setTimeout(() => { update({sessionUpdate:'agent_message',messageId:'follow-up',content:[{type:'text',text:'background completed'}]});state('idle',[],'end_turn'); },100);
   return reply({});
 }
 if (method === 'session/close') return reply({});
 reply({pid:process.pid, childPid:terminal?.pid});
});
`;
const dir = await mkdtemp(join(tmpdir(), 'fox-acp-v2-'));
const processes = createProcessManager(dir);
const packets = [], automatic = [];
let leases = 0;
const poolFor = (env = {}) => createSessionProcesses({
 sessionSystemPrompt: backgroundGuidance,
  spawn: () => processes.spawn(process.execPath, ['-e', fixture], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } }),
  initialize: { protocolVersion: 2 }, log() {}, retired() {},
  dispatch: packet => packets.push(packet),
  acquireBackground: () => { leases++; return () => leases--; },
  onAutomaticTurn: (sid, promise) => automatic.push({ sid, promise }),
  idleMs: 1500,
});
const pool = poolFor(), legacy = poolFor({ TEST_LEGACY: '1' });
const prompt = (sessionId, text) => pool.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
async function until(predicate) {
  for (let i = 0; i < 150; i++) {
    if (await predicate()) return;
    await delay(30);
  }
  assert.fail('expected state did not arrive');
}
function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}
try {
  assert.equal((await legacy.call('initialize')).protocolVersion, 1);
  assert.equal((await pool.call('initialize')).agentCapabilities.loadSession, true);
  const a = await pool.call('session/new');
  assert.equal(a.configOptions[0].id, 'model');
  let finished = false;
  const first = prompt(a.sessionId, 'preview').then(answer => { finished = true; return answer; });
  await until(() => leases === 1);
  assert.equal(finished, false, 'acceptance keeps the foreground runner busy');
  assert.equal((await first).stopReason, 'end_turn');
  assert.equal(leases, 1, 'background keeps its lease after foreground ends');
  assert.deepEqual(pool.listBackgroundTasks(a.sessionId), [{ toolCallId: 'acp-terminal:preview', title: 'Remotion Studio', command: 'Remotion Studio', actions: [] }]);
  assert.deepEqual(pool.listBackgroundTasks('another-session'), []);
  const worker = await pool.call('ping', { sessionId: a.sessionId });
  await delay(1700);
  assert.equal((await pool.call('ping', { sessionId: a.sessionId })).pid, worker.pid, 'reaper skips background work');
  const cancelled = prompt(a.sessionId, 'wait');
  await delay(20);
  await pool.call('session/cancel', { sessionId: a.sessionId });
  assert.equal((await cancelled).stopReason, 'cancelled');
  assert.equal(leases, 1);
  assert.ok(alive(worker.childPid), 'foreground cancel preserves preview');
  await pool.call('more-background', { sessionId: a.sessionId });
  assert.deepEqual(pool.listBackgroundTasks(a.sessionId).map(task => task.title), ['Remotion Studio', 'Watcher', 'Reviewer']);
  assert.equal(leases, 1, 'an omitted snapshot preserves previously reported work');
  await pool.call('complete', { sessionId: a.sessionId });
  await until(() => automatic.length === 1);
  assert.equal((await automatic[0].promise).stopReason, 'end_turn');
  assert.equal(leases, 0);
  assert.ok(packets.some(p => p.params?.update?.content?.text === 'background completed'));
  assert.deepEqual(pool.listBackgroundTasks(a.sessionId), []);
  const resumed = await pool.call('session/load', { sessionId: 'previous', cwd: dir });
  assert.equal(resumed.sessionId, 'previous');
  assert.ok(packets.some(p => p.params?.update?.content?.text === 'history'));
  assert.equal((await prompt(resumed.sessionId, 'early-idle')).stopReason, 'end_turn');
  const held = prompt(resumed.sessionId, 'held');
  await pool.call('ping', { sessionId: resumed.sessionId });
  await pool.call('session/cancel', { sessionId: resumed.sessionId });
  assert.equal((await held).stopReason, 'cancelled', 'an idle state before insertion cannot complete a held prompt');
  const b = await pool.call('session/new');
  assert.notEqual(a.sessionId, b.sessionId);
  await prompt(a.sessionId, 'preview');
  const beforeClose = await pool.call('ping', { sessionId: a.sessionId });
  await pool.call('session/close', { sessionId: a.sessionId });
  assert.equal(leases, 0);
  await until(() => !alive(beforeClose.pid));
  if (process.platform === 'linux') {
    await until(async () => !alive(beforeClose.childPid) || (await readFile('/proc/' + beforeClose.childPid + '/stat', 'utf8').catch(() => '')).includes(') Z '));
  }
  assert.equal((await pool.call('ping', { sessionId: b.sessionId })).pid, Number(b.sessionId.slice(1)));
  console.log('PASS: ACP v2 negotiation, prompt acknowledgements, replay, isolated process trees, background lease, cancellation and automatic follow-up');
} finally {
  pool.kill(); legacy.kill();
  await processes.shutdown();
  await delay(100);
  await rm(dir, { recursive: true, force: true });
}
