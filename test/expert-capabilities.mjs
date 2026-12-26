import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createExpertBridge } from '../server/application/tasks/expert-bridge.mjs';
import { createExpertJobs } from '../server/application/tasks/expert-jobs.mjs';
import { createExpertSessions } from '../server/application/sessions/expert-sessions.mjs';
import { createSteerAction } from '../server/application/tasks/control-actions.mjs';
import { createProviderTaskProtocol } from '../server/infrastructure/providers/task-protocol.mjs';
import { createSessionOperations } from '../server/foundation/operations.mjs';
import { createSessionRunner } from '../server/foundation/task-runner.mjs';

const instances = new Map(), conversations = new Map(), initializations = new Map(), acpProcesses = new Map();
const init = (...extensionMethods) => ({ agentCapabilities: {
  promptCapabilities: { image: true }, _meta: { fox: { extensionMethods, secret: 'not-for-model' } },
} });
function add(id, provider, initialization) {
  const entry = { sessionId: id, title: id, session: {}, events: [], trustAllTools: true };
  instances.set(id, { id, provider, name: id });
  conversations.set(id, new Map([[id, entry]]));
  initializations.set(id, initialization);
  acpProcesses.set(id, {});
  return entry;
}
const main = add('main', 'codex', init('_session/steer'));
main.mainBot = true;
const worker = add('video', 'antigravity', init('session/compact'));
add('text', 'kiro', { agentCapabilities: { _meta: { kiro: { extensionMethods: ['_session/steer'] } } } });
const relay = add('relay', 'ccr', init('_session/steer', 'session/context'));
relay.session.executionClient = 'claude';
const runner = createSessionRunner();
const lifecycle = { ...createSessionOperations({ validate() {} }), sessionBusy: runner.busy };
const deps = { instances, conversations, initializations, acpProcesses, lifecycle, runner, saveConversations: async () => {},
  cancellingPrompts: new Set(), promptKey: (id, sid) => id + ':' + sid };
const sessions = createExpertSessions(deps);
const sent = [];
const steer = createSteerAction({ ...deps, hasActivePrompt: runner.busy, promptBlocks: async text => [{ type: 'text', text }],
  providerTasks: createProviderTaskProtocol({ rpc(id, method, params) {
    sent.push({ id, method, params });
    return { queued: true };
  } }),
});
const started = Promise.withResolvers(), finished = Promise.withResolvers();
const jobs = createExpertJobs({ ...deps, sessions, steer, startAcp() {}, activePrompt: () => ({ offset: 0 }),
  prompt(target, sid, { requestId, onPrompt }) {
    return runner.start(target.id, sid, 'prompt', () => {
      const answer = text => worker.events.push({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
      answer('恢复时回放的旧消息');
      onPrompt(worker.events.length);
      answer('本次处理结果');
      started.resolve();
      return finished.promise;
    }, { taskId: requestId });
  },
});
const bridge = createExpertBridge({ ...deps, sessions, jobs });
const open = () => bridge.open(instances.get('main'), main, 'turn', { nativeExpertTool: true });
const call = (action, args) => bridge.call('main', 'main', { action, ...args }, new AbortController().signal);
const video = { expertId: 'video/video' };
const describe = async () => (await call('describe', video)).capabilities;
let turn = await open();
assert.match(turn.text, /"cli":"agy".*?"steer":false/);
assert(!turn.text.includes('not-for-model'));
const [agy, kiro, ccr] = await call('list');
assert.equal(agy.capabilities.compact, true);
assert.equal(agy.capabilities.userSteer, false);
assert.equal(kiro.capabilities.userSteer, true);
assert.equal(kiro.capabilities.steer, false);
assert.equal(ccr.capabilities.client, 'claude');
assert.equal(ccr.capabilities.background, 'native');
assert.equal((await call('describe', { expertId: 'self' })).capabilities.steer, true);
relay.session.executionClient = 'codex';
assert.equal((await call('list'))[2].capabilities.client, 'codex');
worker.disconnected = true;
assert.equal((await describe()).steer, null);
delete worker.disconnected;
const delegate = () => call('start', { ...video, text: '剪辑' });
for (const slot of ['queueRunning', 'queueSteering']) {
  worker.workState = { [slot]: { id: 'pending', text: '优先完成用户要求' } };
  await assert.rejects(delegate(), /待发队列/);
  assert.equal(worker.expertTask, undefined);
}
delete worker.workState;
const reserved = await delegate();
worker.workState = { queueRunning: { id: 'q', text: '用户刚刚入队' } };
const conflict = await call('wait', { jobId: reserved.jobId });
assert.equal(conflict.status, 'failed');
assert.match(conflict.error, /待发队列/);
delete worker.workState;
const job = await delegate();
const ref = { jobId: job.jobId };
const insert = () => call('steer', { ...ref, text: '先审片' });
await started.promise;
mock.timers.enable({ apis: ['setTimeout'] });
try {
  for (let i = 0; i < 50; i++) {
    const pending = call('wait', ref);
    mock.timers.tick(8000);
    assert.equal((await pending).status, 'running');
  }
} finally { mock.timers.reset(); }
assert.equal((await call('status', ref)).canSteer, false);
await assert.rejects(insert(), /不支持主 Bot 插话/);
assert.equal(sent.length, 0);

// A newer isolated worker takes precedence over the account connection, even mid-turn.
let negotiated = init('session/compact', '_session/steer');
acpProcesses.set('video', { sessionInitialization: sid => sid === 'video' ? negotiated : undefined });
assert.equal((await describe()).steer, true);
const live = (await call('tasks', video))[0];
assert.equal(live.capabilities.steer, true);
assert.equal(live.tasks[0].jobId, job.jobId);
assert(live.tasks[0].canCancel && live.tasks[0].canSteer);
assert.equal((await call('status', ref)).canSteer, true);
await insert();
assert.equal(sent[0].params.foxMainBot, true);
negotiated.agentCapabilities._meta.fox.expertSteer = false;
assert.equal((await describe()).userSteer, true);
assert.equal((await call('status', ref)).canSteer, false);
await assert.rejects(insert(), /不支持主 Bot 插话/);
assert.equal(sent.length, 1);
negotiated = init('_session/steer');
const model = { id: 'model', currentValue: 'default', options: [{ value: 'default', resolvedModel: 'claude-haiku-5-5' }] };
worker.session.configOptions = [model, { id: 'effort', type: 'select', currentValue: 'high' }];
for (const value of ['default', 'haiku', 'gpt-6-Luna', 'gpt-4.1-nano', 'gpt-mini', 'Gemini Flash Lite']) {
  model.currentValue = value;
  const state = await call('describe', video);
  assert(state.canQueue && !state.canDispatch && !state.canSteer && state.capabilities.userSteer);
  assert.equal(state.capabilities.effort, 'high');
  assert.equal(state.capabilities.model, value === 'default' ? 'claude-haiku-5-5' : value);
  await assert.rejects(insert(), /排队/);
  assert.equal((await call('status', ref)).canSteer, false);
}
const user = await steer(instances.get('video'), { sessionId: 'video', text: '用户仍可插话' });
assert.equal(user.status, 200);
assert.equal(sent[1].params.foxMainBot, undefined);
model.currentValue = 'claude-sonnet-4-5';
assert((await call('describe', video)).canDispatch);
const controller = new AbortController();
const expired = bridge.call('main', 'main', { action: 'wait', ...ref }, controller.signal);
controller.abort();
const confirmed = call('wait', ref);
finished.resolve({ stopReason: 'end_turn' });
await assert.rejects(expired, /失效/);
const result = await confirmed;
worker.trustAllTools = false;
await assert.rejects(call('status', ref), /跳过审核/);
worker.trustAllTools = true;
assert.equal(result.output, '本次处理结果');
assert.equal(result.capabilities.steer, true);
assert.equal(result.canSteer, false);
turn.dispose();
for (let i = 0; i < 30; i++) add('extra' + i, 'codex', init('_session/steer'));
add('beyond-preview', 'deepseek', init('session/compact'));
turn = await open();
assert.match(turn.text, /"cli":"agy","connected":true,"steer":true/);
assert.match(turn.text, /"cli":"deepseek","connected":true,"steer":false/);
assert(!turn.text.includes('beyond-preview'));
assert.equal((await call('list')).at(-1).name, 'beyond-preview');
acpProcesses.delete('video');
assert.equal((await describe()).connected, false);
turn.dispose();
await bridge.close();
console.log('PASS: live expert CLI negotiation, independent user steering, upgrade, downgrade and connection loss');
