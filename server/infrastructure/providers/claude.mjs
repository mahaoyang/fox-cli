import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { contextSnapshot, count } from '../../../shared/policies/context-usage/common.js';
import { readLines } from '../rpc/read-lines.mjs';

// Effort starts at Haiku 5.5, Sonnet 4.6, and Opus 4.5.
function effortChoices(model) {
  const version = /^claude-(haiku|sonnet|opus)-(\d+)(?:-(\d+))?(?:-|$)/.exec(model);
  if (!version) return [];
  const [, tier, major, minor = '0'] = version;
  const [minMajor, minMinor] = { haiku: [5, 5], sonnet: [4, 6], opus: [4, 5] }[tier];
  return +major > minMajor || (+major === minMajor && +minor >= minMinor)
    ? ['auto', 'low', 'medium', 'high'] : [];
}

export function claudeModelOptions(model, effort) {
  const choices = effortChoices(model);
  return choices.length ? [{
    id: 'reasoning_effort', category: 'thought_level', name: '思考深度', type: 'select',
    currentValue: choices.includes(effort) ? effort : 'auto',
    options: choices.map((value, index) => ({ value, name: ['自动', '低', '中', '高'][index] })),
  }] : [];
}

export function createClaudeAdapter({ spawn, resolve: resolveBinary, directory, configDirectory, emit, redact, defaultModel }) {
  const sessions = new Map();
  const active = new Map();
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  function removeSessionFiles(nativeId) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(nativeId)) return false;
    const marker = path.join(directory, nativeId);
    let found = existsSync(marker);
    const projects = path.join(configDirectory, 'projects');
    for (const parent of [directory, configDirectory, projects]) {
      if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('Claude Code 会话目录路径已改变');
      }
    }
    if (existsSync(projects)) {
      for (const project of readdirSync(projects, { withFileTypes: true })) {
        if (!project.isDirectory()) continue;
        const folder = path.join(projects, project.name);
        for (const name of [`${nativeId}.jsonl`, nativeId]) {
          const target = path.join(folder, name);
          const entry = lstatSync(target, { throwIfNoEntry: false });
          if (!entry) continue;
          rmSync(target, { recursive: name === nativeId, force: true });
          found = true;
        }
      }
    }
    rmSync(marker, { force: true });
    return found;
  }

  function stop(id, signal = 'SIGTERM') {
    const task = active.get(id);
    if (!task) return;
    task.cancelled = true;
    task.child.kill(signal);
    const timer = setTimeout(() => task.child.kill('SIGKILL'), 3000);
    timer.unref();
    task.child.once('close', () => clearTimeout(timer));
  }
  function forceStop(id, error) {
    const task = active.get(id);
    if (!task) return false;
    task.cancelled = true;
    active.delete(id);
    task.child.kill('SIGKILL');
    task.settle?.(error && task.submitted ? new UnconfirmedResultError(error) : error);
    return true;
  }

  function publishContext(id, context) {
    emit({ sessionId: id, update: {
      sessionUpdate: 'session_info_update',
      _meta: { fox: context ? { kind: 'context_usage', context } : { contextUsageInvalidated: true } },
    } });
  }

  function prompt(id, state, blocks, compact = false) {
    if (active.has(id)) throw new Error('会话已有运行任务');
    const marker = path.join(directory, state.nativeId);
    if (compact && !existsSync(marker)) return { compacted: false, error: '当前 Claude Code 会话还没有可压缩的消息' };
    const args = [
      '--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages',
      ...(effortChoices(state.model).includes(state.effort) && state.effort !== 'auto' ? ['--effort', state.effort] : []),
      ...(state.model === 'default' ? [] : ['--model', state.model]), '--strict-mcp-config', '--setting-sources', '',
      '--permission-mode', state.trusted ? 'bypassPermissions' : 'dontAsk',
      existsSync(marker) ? '--resume' : '--session-id', state.nativeId,
    ];
    const child = spawn(state.binary, args, state.cwd);
    const task = { child, cancelled: false, compact, stdinClosed: compact };
    active.set(id, task);
    const content = blocks.map(block => block.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } }
      : { type: 'text', text: block.type === 'resource' ? block.resource.text : block.text });
    return new Promise((resolve, reject) => {
      let result, error, lastUsage, stdoutMessage, stderr = '', settled = false;
      let compacted = false, compactError;
      const done = (fn, value) => { if (settled) return; settled = true; active.delete(id); fn(value); };
      task.settle = cause => done(cause ? reject : resolve, cause || (compact ? { compacted: false, stopReason: 'cancelled' } : { stopReason: 'cancelled' }));
      const streamed = new Map();
      const update = value => emit({ sessionId: id, update: value });
      const fail = cause => { error ||= cause; child.kill(); };
      child.once('error', cause => { error ||= cause; });
      child.stdin.on('error', cause => { error ||= cause; });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
      readLines(child.stdout, line => {
        if (task.cancelled || !line) return;
        try {
          const event = JSON.parse(line);
          if (event.type === 'result') {
            result = event;
            if (!task.stdinClosed) { task.stdinClosed = true; child.stdin.end(); }
            return;
          }
          if (compact) {
            if (event.type === 'system' && event.subtype === 'compact_boundary') compacted = true;
            if (event.local_command_run?.command === 'compact' && event.local_command_outcome?.kind === 'failed') {
              compactError = event.message?.content?.find(block => block.type === 'text')?.text;
            }
            return;
          }
          if (event.type === 'stream_event') {
            const stream = event.event;
            if (stream?.type === 'message_start') stdoutMessage = stream.message?.id;
            if (stream?.type === 'content_block_delta' && stdoutMessage) {
              const messageId = `${stdoutMessage}:${stream.index}`;
              const text = stream.delta?.text || stream.delta?.thinking;
              if (text) {
                streamed.set(messageId, (streamed.get(messageId) || 0) + text.length);
                update({
                  sessionUpdate: stream.delta.type === 'thinking_delta' ? 'agent_thought_chunk' : 'agent_message_chunk',
                  messageId, content: { type: 'text', text },
                });
              }
            }
          }
          if (event.type === 'assistant') {
            const usage = event.message?.usage;
            if (!event.isSynthetic && count(usage?.input_tokens) != null && count(usage?.output_tokens) != null) {
              lastUsage = { usage, model: event.message.model };
            }
            for (const [index, block] of (event.message?.content || []).entries()) {
              const messageId = `${event.message.id || event.uuid || randomUUID()}:${index}`;
              if (block.type === 'text' || block.type === 'thinking') {
                const text = (block.text || block.thinking || '').slice(streamed.get(messageId) || 0);
                streamed.delete(messageId);
                if (text) update({
                  sessionUpdate: block.type === 'text' ? 'agent_message_chunk' : 'agent_thought_chunk',
                  messageId, content: { type: 'text', text },
                });
                update({ sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'message_completed', messageId } } });
              }
              if (block.type === 'tool_use') update({ sessionUpdate: 'tool_call', toolCallId: block.id, title: block.name, status: 'in_progress', rawInput: block.input });
            }
          }
          if (event.type === 'user' && Array.isArray(event.message?.content)) {
            for (const block of event.message.content.filter(part => part.type === 'tool_result')) {
              update({ sessionUpdate: 'tool_call_update', toolCallId: block.tool_use_id, status: block.is_error ? 'failed' : 'completed' });
            }
          }
        } catch (cause) { fail(cause); }
      }, fail);
      child.once('close', code => {
        if (settled) return;
        if (result?.session_id === state.nativeId && !result.is_error) {
          try { writeFileSync(marker, '', { mode: 0o600 }); } catch (cause) { error ||= cause; }
        }
        if (task.cancelled && !result) return done(resolve, compact ? { compacted: false, stopReason: 'cancelled' } : { stopReason: 'cancelled' });
        if (error || code !== 0 || result?.subtype !== 'success' || result.is_error) {
          const failure = new Error(redact(error?.message || result?.errors?.join('\n') || result?.result || stderr.trim() || `Claude Code 回复未完成 (${code})`));
          return done(reject, !result && task.submitted ? new UnconfirmedResultError(failure) : failure);
        }
        if (compact) {
          if (compactError || !compacted) {
            return done(resolve, { compacted: false, error: redact(compactError || 'Claude Code 未确认压缩完成') });
          }
          state.context = undefined;
          publishContext(id, null);
          return done(resolve, { compacted: true });
        }
        if (lastUsage) {
          // The result's token totals include all requests in the turn. Use only
          // the latest assistant message for the current context occupancy.
          const { usage, model } = lastUsage;
          const size = result.modelUsage?.[model]?.contextWindow ?? result.modelUsage?.[state.model]?.contextWindow;
          const used = usage.input_tokens + usage.output_tokens +
            (count(usage.cache_creation_input_tokens) ?? 0) + (count(usage.cache_read_input_tokens) ?? 0);
          state.context = contextSnapshot({ used, size, source: 'claude', provider: 'claude', model: state.model });
          publishContext(id, state.context);
        }
        const outputTokens = count(result?.usage?.output_tokens) ?? count(lastUsage?.usage?.output_tokens);
        update({ sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'turn_completion', status: 'completed', ...(outputTokens != null ? { outputTokens } : {}) } } });
        done(resolve, { stopReason: 'end_turn' });
      });
      const payload = JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }) + '\n';
      const written = cause => {
        if (cause) error ||= cause;
        else task.submitted = true;
      };
      if (compact) child.stdin.end(payload, written);
      else child.stdin.write(payload, written);
    });
  }

  const adapter = new EventEmitter();
  let closed = false;
  adapter.kill = () => {
    if (closed) return;
    closed = true;
    for (const id of [...active.keys()]) forceStop(id, new Error('Claude Code 已断开'));
    sessions.clear();
    adapter.emit('exit');
  };
  adapter.settleCancelledPrompt = sessionId => forceStop(sessionId, new Error('提供商未确认停止'));
  const models = [
    { value: 'default', name: 'Claude Code 默认模型' },
    { value: 'sonnet', name: 'Claude Sonnet' },
    { value: 'opus', name: 'Claude Opus' },
    { value: 'haiku', name: 'Claude Haiku' },
  ];
  function configOptions(model, effort) {
    const options = claudeModelOptions(model, effort);
    if (defaultModel) options.unshift({ id: 'model', name: '模型', type: 'select', currentValue: model, options: models });
    return options;
  }
  adapter.call = async (method, params = {}) => {
    if (closed) throw new Error('Claude Code 已断开');
    const { sessionId, nativeSessionId, cwd } = params;
    const model = defaultModel
      ? [params.model, defaultModel(), 'default'].find(value => models.some(option => option.value === value))
      : params.model;
    if (defaultModel && method === 'initialize') return {
      protocolVersion: 1, agentInfo: { name: 'Claude Code', protocol: 'Stream JSON' },
      agentCapabilities: {
        loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { close: {}, delete: {} },
        _meta: { fox: { extensionMethods: ['session/context', 'session/compact', '_session/steer'] } },
      },
    };
    if (defaultModel && method === 'fox/modelOptions') return { configOptions: configOptions(model, params.reasoningEffort) };
    if (method === 'session/new' || method === 'session/load') {
      if (method === 'session/load' && !nativeSessionId && !params.allowEmpty) throw new Error('旧 CCR 直连会话请通过新会话继续');
      const nativeId = nativeSessionId || randomUUID();
      if (!/^[0-9a-f-]{36}$/i.test(nativeId)) throw new Error('Claude Code 会话 ID 无效');
      const id = sessionId || nativeId;
      const binary = await resolveBinary();
      if (closed) throw new Error('Claude Code 已断开');
      sessions.set(id, { binary, nativeId, cwd, model, effort: params.reasoningEffort, trusted: params._meta?.kiro?.policyPreset?.includes('allow-all') === true });
      return { sessionId: id, nativeSessionId: nativeId, cwd, configOptions: configOptions(model, params.reasoningEffort) };
    }
    const state = sessions.get(sessionId);
    if (method === 'session/delete') {
      if (active.has(sessionId)) throw new Error('会话正在执行');
      const found = removeSessionFiles(nativeSessionId || state?.nativeId);
      sessions.delete(sessionId);
      return { found };
    }
    if (method === 'session/close') { stop(sessionId); sessions.delete(sessionId); return {}; }
    if (method === 'session/cancel') { stop(sessionId); return {}; }
    if (!state) throw new Error('Claude Code 会话未连接');
    if (method === 'session/context') {
      publishContext(sessionId, state.context);
      return { context: state.context };
    }
    if (method === 'session/set_config_option') {
      if (params.configId === 'model') {
        if (defaultModel && !models.some(option => option.value === params.value)) throw Object.assign(new Error('模型不在当前可用列表中'), { rpcRejected: true });
        if (state.model !== params.value) {
          state.context = undefined;
          publishContext(sessionId, null);
        }
        state.model = params.value;
      }
      else if (params.configId === 'reasoning_effort' && effortChoices(state.model).includes(params.value)) state.effort = params.value;
      else throw Object.assign(new Error('此 Claude 模型不支持该思考档位'), { rpcRejected: true });
      return { configOptions: configOptions(state.model, state.effort) };
    }
    if (method === 'session/prompt') return prompt(sessionId, state, params.prompt);
    if (method === '_session/steer') {
      const task = active.get(sessionId);
      if (!task || task.compact || task.cancelled || task.stdinClosed || !task.child.stdin?.writable) {
        return { queued: false, dropped: '当前没有可插话的运行任务' };
      }
      const blocks = Array.isArray(params.prompt) && params.prompt.length
        ? params.prompt
        : [{ type: 'text', text: String(params.message || '') }];
      const content = blocks.map(block => block.type === 'image'
        ? { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } }
        : { type: 'text', text: block.type === 'resource' ? block.resource.text : block.text });
      task.child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }) + '\n');
      emit({ sessionId, update: { sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'steering_injected', messageId: params.messageId } } } });
      return { queued: true };
    }
    if (method === 'session/compact') return prompt(sessionId, state, [{ type: 'text', text: '/compact' }], true);
    throw new Error(`Claude Code 不支持操作 ${method}`);
  };
  return adapter;
}
