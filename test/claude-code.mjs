import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createClaudeAdapter } from '../server/infrastructure/providers/claude.mjs';
import { previewMessages } from '../shared/policies/history-preview.js';
import { extensions } from '../shared/policies/providers.js';
import { quotaValues } from '../public/components/account-usage/adapters.js';
import { createPricing } from '../public/components/model-pricing/model-pricing.js';

const pricing = createPricing();
const directory = await mkdtemp(path.join(os.tmpdir(), 'fox-claude-stream-'));
const packets = [], invocations = [];
const models = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'max'] },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'xhigh'] },
  { value: 'claude-haiku-4-5-20251001', overflow: true, supportsEffort: false },
];
let emptyUsage = 0;
function spawn(_binary, args, _cwd, extraEnv) {
  invocations.push(args);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { child.killed = true; },
  });
  const send = packet => child.stdout.write(JSON.stringify(packet) + '\n');
  child.stdin.once('data', chunk => {
    const payload = JSON.parse(chunk);
    if (payload.type === 'control_request') {
      if (payload.request.subtype === 'initialize') {
        assert.equal(extraEnv.DISABLE_TELEMETRY, '1');
        assert.equal(extraEnv.CLAUDE_CODE_GB_DISK_CACHE_WHEN_TELEMETRY_OFF, '1');
        assert(Object.hasOwn(extraEnv, 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'));
        assert.equal(extraEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC);
      } else assert.equal(extraEnv, undefined);
      const response = payload.request.subtype === 'initialize' ? { models } : emptyUsage-- > 0 ? { rate_limits_available: true } : {
        subscription_type: 'pro', rate_limits_available: true, rate_limits: {
          five_hour: { utilization: 0, resets_at: '2026-12-07T13:40:00Z' },
          seven_day: { utilization: 61, resets_at: '2026-12-08T21:00:00Z' },
        },
      };
      send({ type: 'control_response', response: { request_id: 'fox', subtype: 'success', response } });
    } else {
      const nativeId = args.at(-1);
      const id = args.includes('--resume') ? 'second' : 'first';
      const stream = event => send({ type: 'stream_event', event });
      const snapshot = (uuid, content) => send({ type: 'assistant', uuid, message: { id, content: [content] } });
      stream({ type: 'message_start', message: { id } });
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } });
      snapshot(id + '-thought', { type: 'thinking', thinking: '' });
      stream({ type: 'content_block_stop', index: 0 });
      stream({ type: 'content_block_start', index: 1, content_block: { type: 'text' } });
      stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Fox ' } });
      snapshot(id + '-text', { type: 'text', text: 'Fox reply' });
      stream({ type: 'content_block_delta', index: 2, delta: { type: 'thinking_delta', thinking: '', estimated_tokens: 50 } });
      stream({ type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: '{"path":"abc"}' } });
      stream({ type: 'message_delta', usage: { output_tokens: 70 } });
      stream({ type: 'content_block_stop', index: 1 });
      snapshot(id + '-text', { type: 'text', text: 'Fox reply' });
      send({ type: 'result', subtype: 'success', session_id: nativeId, is_error: false });
    }
    child.stdout.end();
    setImmediate(() => child.emit('close', 0));
  });
  return child;
}
const adapter = createClaudeAdapter({
  spawn, resolve: () => 'fixture', defaultModel: () => 'haiku', directory,
  configDirectory: directory, emit: packet => packets.push(packet), redact: value => value, usageRetryMs: 0,
});
try {
  const { configOptions: [catalog, effort] } = await adapter.call('fox/modelOptions');
  assert.deepEqual(catalog.options.map(o => o.overflow), [false, false, true]);
  assert.deepEqual(catalog.options.map(o => o.value), models.map(o => o.value));
  assert.deepEqual(effort.options.map(o => o.value), ['auto', 'low', 'high', 'xhigh']);
  assert.deepEqual(pricing.modelPrice({ provider: 'claude' }, catalog.options[0]), [4, 20, 0.2]);
  assert.deepEqual(pricing.modelPrice({ provider: 'claude' }, catalog.options[2]), [1, 5, 0.1]);
  const now = Date.now;
  const before = invocations.length;
  try {
    await adapter.call('fox/modelOptions');
    assert.equal(invocations.length, before);
    Date.now = () => now() + 61000;
    models.push({ value: 'opus', resolvedModel: 'claude-opus-5-6' });
    const [fresh] = await Promise.all([adapter.call('fox/modelOptions'), adapter.call('fox/modelOptions')]);
    assert.equal(invocations.length, before + 1);
    assert.equal(fresh.configOptions[0].options.at(-1).name, 'Opus 5.6');
  } finally {
    models.pop();
    Date.now = now;
  }
  const { data } = await adapter.call('account/usage');
  assert.deepEqual(quotaValues('claude', data, Date.parse('2026-12-07T12:00:00Z')), { top: '100%', bottom: '39%' });
  assert.equal(data.rateLimits.secondary.resetsAt, Date.parse('2026-12-08T21:00:00Z') / 1000);
  emptyUsage = 1;
  assert.match((await adapter.call('account/usage')).message, /额度字段为空/);
  assert(extensions(await adapter.call('initialize')).includes('_session/steer'), 'the live connection accepts mid-turn input');
  const session = await adapter.call('session/new', { cwd: directory, reasoningEffort: 'xhigh' });
  const { sessionId, nativeSessionId } = session;
  const prompt = { sessionId, prompt: [{ type: 'text', text: 'Hello' }] };
  await adapter.call('session/prompt', prompt);
  assert.equal(invocations.at(-1)[invocations.at(-1).indexOf('--effort') + 1], 'xhigh');
  const progress = packets.map(p => p.update._meta?.fox).filter(m => m?.kind === 'output_progress').map(m => m.tokens);
  assert.deepEqual(progress, [1, 51, 55, 70], 'text, thinking and tool input estimates, then the actual count');

  // A native log can survive a restart without Fox's successful-turn marker.
  const project = path.join(directory, 'projects', 'project');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, nativeSessionId + '.jsonl'), '');
  await unlink(path.join(directory, nativeSessionId));
  await adapter.call('session/load', { ...session, model: 'haiku', reasoningEffort: 'high' });
  await adapter.call('session/prompt', prompt);
  assert(invocations.at(-1).includes('--resume'));
  assert.deepEqual(previewMessages(packets).map(({ text }) => text), ['Fox reply', 'Fox reply']);
  const updated = await adapter.call('session/set_config_option', { sessionId, configId: 'model', value: models[2].value });
  assert.equal(updated.configOptions.length, 1);
  const switchedBack = await adapter.call('session/set_config_option', { sessionId, configId: 'model', value: 'haiku' });
  assert.equal(switchedBack.configOptions[1].currentValue, 'auto');
  // Fast mode is offered only for advertised models and lasts only for the session.
  const speedOf = result => result.configOptions.find(option => option.id === 'speed')?.currentValue;
  const setOption = (configId, value) => adapter.call('session/set_config_option', { sessionId, configId, value });
  assert.equal(speedOf(switchedBack), undefined);
  await assert.rejects(setOption('speed', 'fast'));
  const realNow = Date.now;
  models.push({ value: 'fast-capable', supportsFastMode: true });
  try {
    Date.now = () => realNow() + 600000;
    await adapter.call('fox/modelOptions');
    assert.equal(speedOf(await setOption('model', 'fast-capable')), 'standard');
    await adapter.call('session/prompt', prompt);
    assert(!invocations.at(-1).includes('--settings'));
    assert.equal(speedOf(await setOption('speed', 'fast')), 'fast');
    await adapter.call('session/prompt', prompt);
    assert.equal(invocations.at(-1)[invocations.at(-1).indexOf('--settings') + 1], '{"fastMode":true}');
    assert.equal(speedOf(await adapter.call('session/new', { cwd: directory, model: 'fast-capable' })), 'standard');
    await setOption('model', 'haiku');
    assert.equal(speedOf(await setOption('model', 'fast-capable')), 'standard');
  } finally {
    models.pop();
    Date.now = realNow;
  }
} finally {
  adapter.kill();
  await rm(directory, { recursive: true, force: true });
}
console.log('PASS: Claude streamed blocks, resume without marker, advertised models and effort, reference prices and subscription windows');

{
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { claudeCachedUsage } = await import('../server/infrastructure/providers/claude-control.mjs');
  const folder = mkdtempSync(`${tmpdir()}/fox-usage-`), file = `${folder}/.claude.json`;
  const save = accountUuid => writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: 'a' },
    cachedUsageUtilization: { accountUuid, fetchedAtMs: 5, utilization: { five_hour: { utilization: 7 } } } }));
  save('a');
  assert.equal(claudeCachedUsage(file).rateLimits.primary.usedPercent, 7);
  assert.equal(claudeCachedUsage(file).fetchedAt, 5);
  save('other');
  assert.equal(claudeCachedUsage(file), null, 'another account\'s snapshot is ignored');
  rmSync(folder, { recursive: true });
}

{
  const root = await mkdtemp(path.join(os.tmpdir(), 'fox-claude-background-'));
  const packets = [], automatic = [], children = [];
  let leases = 0;
  const backgroundAdapter = createClaudeAdapter({
    spawn(_binary, args) {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), messages: [],
        kill() { child.emit('close', 0); },
      });
      child.send = packet => child.stdout.write(JSON.stringify(packet) + '\n');
      child.stdin.on('data', raw => {
        const message = JSON.parse(raw);
        if (message.request?.subtype === 'initialize') {
          child.send({ type: 'control_response', response: { request_id: 'fox', subtype: 'success', response: { models } } });
          child.emit('close', 0);
        } else child.messages.push(message);
      });
      if (!args.includes('--no-session-persistence')) {
        assert.match(args[args.indexOf('--append-system-prompt') + 1], /background for ASR transcription.*run_in_background: true/);
        children.push(child);
      }
      return child;
    },
    resolve: () => 'fixture', defaultModel: () => 'haiku', directory: root, configDirectory: root,
    emit: packet => packets.push(packet), redact: value => value,
    acquireBackground: () => { leases++; return () => { leases--; }; },
    onAutomaticTurn: (sessionId, promise) => automatic.push({ sessionId, promise }),
  });
  try {
    const { sessionId, nativeSessionId } = await backgroundAdapter.call('session/new', { cwd: root });
    const input = text => backgroundAdapter.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    const original = input('渲染后检查');
    const [child] = children;
    const send = data => child.send({ session_id: nativeSessionId, ...data });
    const result = origin => send({ type: 'result', subtype: 'success', is_error: false, origin });
    const renderTask = { task_type: 'local_bash', task_id: 'render', run_id: 'render-1', description: '渲染' };
    send({ type: 'system', subtype: 'background_tasks_changed', tasks: [renderTask] });
    assert.deepEqual(backgroundAdapter.listBackgroundTasks(sessionId).map(task => task.title), ['渲染']);
    send({ type: 'system', subtype: 'task_started', ...renderTask, is_backgrounded: true });
    send({ type: 'system', subtype: 'background_tasks_changed', tasks: [renderTask] });
    assert.equal(packets.filter(packet => packet.update.toolCallId === 'claude-background:render-1').length, 1);
    result();
    assert.equal((await original).stopReason, 'end_turn');
    assert.equal(child.stdin.writableEnded, false);
    assert.equal(leases, 1);

    const second = input('告诉我预览位置');
    assert.equal(children.length, 1);
    assert.equal(child.messages.length, 2, 'new input uses the connection with the live task');
    result();
    await second;

    send({ type: 'system', subtype: 'task_notification', task_id: 'render', run_id: 'render-1', status: 'completed', summary: '渲染完成' });
    send({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    assert.deepEqual(backgroundAdapter.listBackgroundTasks(sessionId), []);
    const origin = { kind: 'task-notification' };
    // The native CLI may stream the continuation without a synthetic user echo.
    send({ type: 'stream_event', event: { type: 'message_start', message: { id: 'follow-up' } } });
    assert.equal(automatic.length, 1);
    assert.equal(automatic[0].sessionId, sessionId);
    const third = input('通过了吗');
    assert.equal(child.messages.length, 2, 'user input waits for the native follow-up');
    send({ type: 'assistant', message: { id: 'follow-up', content: [{ type: 'text', text: '已完成质检' }] } });
    result(origin);
    assert.equal((await automatic[0].promise).stopReason, 'end_turn');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(child.messages.length, 3, 'only actual user input is sent to Claude');
    assert.equal(child.messages[2].message.content[0].text, '通过了吗');
    assert.ok(packets.every(packet => packet.sessionId === sessionId));
    assert.equal(packets.findLast(packet => packet.update.toolCallId === 'claude-background:render-1').update.status, 'completed');
    assert.equal(previewMessages(packets).filter(message => message.text === '已完成质检').length, 1);

    await backgroundAdapter.call('session/cancel', { sessionId });
    const interrupt = child.messages.at(-1);
    assert.equal(interrupt.request.subtype, 'interrupt');
    send({ type: 'control_response', response: { request_id: interrupt.request_id, subtype: 'success' } });
    result();
    assert.equal((await third).stopReason, 'cancelled');
    assert.equal(child.stdin.writableEnded, false, 'a native interrupt leaves the session connected');

    const outputDir = path.join(root, 'output', nativeSessionId, 'tasks');
    await mkdir(outputDir, { recursive: true });
    const outputFile = path.join(outputDir, 'dev.output');
    await writeFile(outputFile, 'ready on 5173');
    send({ type: 'assistant', message: { id: 'launch', content: [{ type: 'tool_use', id: 'bash-1', name: 'Bash', input: { command: 'npm run dev', description: '启动预览服务' } }] } });
    send({ type: 'user', tool_use_result: { backgroundTaskId: 'dev', backgroundOutputPath: outputFile }, message: { content: [{ type: 'tool_result', tool_use_id: 'bash-1', content: `Command running in background with ID: dev. Output is being written to: ${outputFile}` }] } });
    await new Promise(resolve => setImmediate(resolve));
    const background = action => backgroundAdapter.backgroundTask(sessionId, { toolCallId: 'claude-background:dev', action });
    assert.deepEqual(backgroundAdapter.listBackgroundTasks(sessionId), [{ toolCallId: 'claude-background:dev', title: '启动预览服务', command: 'npm run dev', actions: ['output', 'stop'] }]);
    assert.deepEqual(backgroundAdapter.listBackgroundTasks('other-session'), []);
    assert.equal((await background('output')).output, 'ready on 5173');
    const described = packets.findLast(packet => packet.update.toolCallId === 'claude-background:dev').update;
    assert.deepEqual([described.title, described.rawInput], ['启动预览服务', 'npm run dev']);
    const stopping = background('stop');
    const duplicateStop = background('stop');
    await new Promise(resolve => setImmediate(resolve));
    const stopRequest = child.messages.at(-1);
    assert.deepEqual(stopRequest.request, { subtype: 'stop_task', task_id: 'dev' });
    send({ type: 'control_response', response: { request_id: stopRequest.request_id, subtype: 'success' } });
    assert.equal((await stopping).stopped, true);
    assert.equal((await duplicateStop).stopped, true);
    assert.deepEqual(backgroundAdapter.listBackgroundTasks(sessionId), []);
    assert.equal(packets.findLast(packet => packet.update.toolCallId === 'claude-background:dev').update.status, 'cancelled');
    await assert.rejects(background('stop'), /已结束/);

    send({ type: 'system', subtype: 'task_started', task_type: 'local_bash', is_backgrounded: true, task_id: 'validate' });
    send({ type: 'system', subtype: 'task_notification', task_id: 'validate', status: 'completed' });
    let fourthFinished = false;
    const fourth = input('这条是新的用户消息').then(value => { fourthFinished = true; return value; });
    const fourthMessage = child.messages.at(-1);
    send({ type: 'user', origin });
    result(origin);
    await automatic[1].promise;
    assert.equal(fourthFinished, false, 'an automatic result cannot settle a nearby human prompt');
    send({ type: 'user', uuid: fourthMessage.uuid, isReplay: true });
    result();
    assert.equal((await fourth).stopReason, 'end_turn');

    await backgroundAdapter.call('session/close', { sessionId });
    assert.equal(leases, 0);
  } finally {
    backgroundAdapter.kill();
    await rm(root, { recursive: true, force: true });
  }
  console.log('PASS: Claude keeps background jobs across prompts, tracks native follow-up, and interrupts without closing the stream');
}

{
  const root = await mkdtemp(path.join(os.tmpdir(), 'fox-claude-steer-'));
  const packets = [], children = [];
  const steerAdapter = createClaudeAdapter({
    spawn(_binary, args) {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), messages: [],
        kill() { child.emit('close', 0); },
      });
      child.send = packet => child.stdout.write(JSON.stringify(packet) + '\n');
      child.stdin.on('data', raw => {
        const message = JSON.parse(raw);
        if (message.request?.subtype === 'initialize') { child.send({ type: 'control_response', response: { request_id: 'fox', subtype: 'success', response: { models } } }); child.emit('close', 0); }
        else child.messages.push(message);
      });
      if (!args.includes('--no-session-persistence')) children.push(child);
      return child;
    },
    resolve: () => 'fixture', defaultModel: () => 'haiku', directory: root, configDirectory: root,
    emit: packet => packets.push(packet), redact: value => value,
  });
  try {
    const { sessionId, nativeSessionId } = await steerAdapter.call('session/new', { cwd: root });
    const steer = text => steerAdapter.call('_session/steer', { sessionId, message: text, prompt: [{ type: 'text', text }] });
    assert.equal((await steer('没有任务')).queued, false, 'no running turn, nothing to steer');
    let prompt = steerAdapter.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '开始' }] });
    const [child] = children;
    const send = data => child.send({ session_id: nativeSessionId, ...data });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(await steer('改成英文'), { queued: true });
    const sent = child.messages.at(-1);
    assert.equal(sent.type, 'user');
    assert.equal(sent.message.content[0].text, '改成英文');
    assert.ok(packets.some(packet => packet.update.sessionUpdate === 'user_message_chunk' && packet.update.content.text === '改成英文'));
    // Claude folds the message into the running turn: one result settles both.
    send({ type: 'user', isReplay: true, uuid: sent.uuid, message: { role: 'user', content: [{ type: 'text', text: '改成英文' }] } });
    send({ type: 'result', subtype: 'success', is_error: false });
    assert.equal((await prompt).stopReason, 'end_turn');
    assert.equal(child.stdin.writableEnded, false);

    // A message that arrives too late is answered as the next turn: wait for that result too.
    prompt = steerAdapter.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '再来' }] });
    await new Promise(resolve => setImmediate(resolve));
    await steer('补一句');
    const late = child.messages.at(-1);
    let settled = false;
    prompt.then(() => { settled = true; });
    send({ type: 'result', subtype: 'success', is_error: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, 'the first result does not settle a turn with unanswered steering');
    send({ type: 'user', isReplay: true, uuid: late.uuid, message: { role: 'user', content: [{ type: 'text', text: '补一句' }] } });
    send({ type: 'assistant', message: { id: 'answer', content: [{ type: 'text', text: '好的' }] } });
    send({ type: 'result', subtype: 'success', is_error: false });
    assert.equal((await prompt).stopReason, 'end_turn');
    assert.equal((await steer('结束后')).queued, false, 'a finished turn rejects steering');
    prompt = steerAdapter.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '开始' }] });
    await new Promise(resolve => setImmediate(resolve));
    await steer('待处理');
    await steerAdapter.call('session/cancel', { sessionId });
    const interrupt = child.messages.at(-1);
    assert.equal(interrupt.request.cancel_queued, true);
    send({ type: 'control_response', response: { request_id: interrupt.request_id, subtype: 'success' } });
    send({ type: 'result', subtype: 'success' });
    assert.equal((await prompt).stopReason, 'cancelled');
  } finally {
    steerAdapter.kill();
    await rm(root, { recursive: true, force: true });
  }
  console.log('PASS: Claude steering is written to the live connection, folded into the turn or answered as the next result');
}
