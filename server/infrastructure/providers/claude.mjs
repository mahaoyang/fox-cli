import { createOutputProgress, estimateOutputTokens } from '../../../shared/policies/output-progress.js';
import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { contextPacket, count } from '../../../shared/policies/context-usage/common.js';
import { claudeContext } from '../../../shared/policies/context-usage/adapters/claude.js';
import { claudeCachedUsage, claudeControl, claudeStreamUsage, claudeUsage } from './claude-control.mjs';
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

const nativeSessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const effortLabels = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };

export function claudeModelOptions(model, effort, advertised) {
  const choices = advertised ?? effortChoices(model);
  return choices.length ? [{
    id: 'reasoning_effort', category: 'thought_level', name: '思考深度', type: 'select',
    currentValue: choices.includes(effort) ? effort : 'auto',
    options: choices.map(value => ({ value, name: effortLabels[value] || value })),
  }] : [];
}

export function createClaudeAdapter({ spawn, resolve: resolveBinary, directory, configDirectory, emit, redact, defaultModel, controlCwd, log = () => {}, onUsage = () => {}, usageCacheFile }) {
  const sessions = new Map();
  const active = new Map();
  const controls = new AbortController();
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  function* projectFolders() {
    const projects = path.join(configDirectory, 'projects');
    for (const parent of [directory, configDirectory, projects]) {
      if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('Claude Code 会话目录路径已改变');
      }
    }
    if (!existsSync(projects)) return;
    for (const project of readdirSync(projects, { withFileTypes: true })) {
      if (project.isDirectory()) yield path.join(projects, project.name);
    }
  }

  function hasNativeTranscript(nativeId) {
    for (const folder of projectFolders()) {
      if (lstatSync(path.join(folder, `${nativeId}.jsonl`), { throwIfNoEntry: false })?.isFile()) return true;
    }
    return false;
  }

  function removeSessionFiles(nativeId) {
    if (!nativeSessionIdPattern.test(nativeId)) return false;
    const marker = path.join(directory, nativeId);
    let found = existsSync(marker);
    for (const folder of projectFolders()) {
      for (const name of [`${nativeId}.jsonl`, nativeId]) {
        const target = path.join(folder, name);
        if (!lstatSync(target, { throwIfNoEntry: false })) continue;
        rmSync(target, { recursive: name === nativeId, force: true });
        found = true;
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

  const publishContext = (id, context, live) => emit(contextPacket(id, context, { live }));

  function readContext(state, last, result) {
    const native = result?.modelUsage?.[last.model]?.contextWindow ?? result?.modelUsage?.[state.model]?.contextWindow;
    if (native) state.contextWindow = { model: last.model, size: native };
    const size = native ?? (state.contextWindow?.model === last.model ? state.contextWindow.size : undefined);
    return claudeContext(last, { size, selected: state.model });
  }

  const controlArgs = ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--strict-mcp-config', '--setting-sources', ''];
  async function control(subtype) {
    const binary = await resolveBinary();
    if (closed) throw new Error('Claude Code 已断开');
    return claudeControl(spawn(binary, [...controlArgs, '--no-session-persistence'], controlCwd), subtype, controls.signal);
  }

  function prompt(id, state, blocks, compact = false) {
    if (active.has(id)) throw new Error('会话已有运行任务');
    const marker = path.join(directory, state.nativeId);
    const resume = lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
      (state.recoverNative && hasNativeTranscript(state.nativeId));
    if (compact && !resume) return { compacted: false, error: '当前 Claude Code 会话还没有可压缩的消息' };
    const args = [
      ...controlArgs, '--include-partial-messages',
      ...(choicesFor(state.model).includes(state.effort) && state.effort !== 'auto' ? ['--effort', state.effort] : []),
      ...(state.model === 'default' ? [] : ['--model', state.model]),
      '--permission-mode', state.trusted ? 'bypassPermissions' : 'dontAsk',
      resume ? '--resume' : '--session-id', state.nativeId,
    ];
    const content = blocks.map(block => block.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } }
      : { type: 'text', text: block.type === 'resource' ? block.resource.text : block.text });
    const child = spawn(state.binary, args, state.cwd);
    state.recoverNative = true;
    const task = { child, cancelled: false };
    active.set(id, task);
    return new Promise((resolve, reject) => {
      let result, error, lastUsage, stdoutMessage, activeBlock, stderr = '', settled = false;
      let compacted = false, compactError;
      const done = (fn, value) => { if (settled) return; settled = true; active.delete(id); fn(value); };
      task.settle = cause => done(cause ? reject : resolve, cause || (compact ? { compacted: false, stopReason: 'cancelled' } : { stopReason: 'cancelled' }));
      const streamed = new Map();
      const completed = new Set();
      const assistantEvents = new Set();
      const toolsSeen = new Set();
      const update = value => emit({ sessionId: id, update: value });
      const progress = createOutputProgress(tokens => update({ sessionUpdate: 'session_info_update',
        _meta: { fox: { kind: 'output_progress', tokens } } }));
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
            if (!child.stdin.writableEnded) child.stdin.end();
            return;
          }
          if (event.type === 'rate_limit_event') {
            const usage = claudeStreamUsage(event.rate_limit_info);
            if (usage) onUsage(usage);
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
            if (event.parent_tool_use_id) return;
            if (stream?.type === 'message_start') { stdoutMessage = stream.message?.id; activeBlock = undefined; progress.start(); }
            if (stream?.type === 'content_block_delta') {
              const { estimated_tokens: estimate, text, thinking, partial_json: json } = stream.delta || {};
              progress.add(count(estimate) ?? estimateOutputTokens(text || thinking || json));
            }
            if (stream?.type === 'message_delta' && count(stream.usage?.output_tokens) != null) {
              progress.finish(stream.usage.output_tokens);
            }
            if (stream?.type === 'content_block_start') activeBlock = { index: stream.index, type: stream.content_block?.type };
            if (stream?.type === 'content_block_delta' && stdoutMessage) {
              const messageId = `${stdoutMessage}:${stream.index}`;
              const text = stream.delta?.text || stream.delta?.thinking;
              if (text && !completed.has(messageId)) {
                streamed.set(messageId, (streamed.get(messageId) || '') + text);
                update({
                  sessionUpdate: stream.delta.type === 'thinking_delta' ? 'agent_thought_chunk' : 'agent_message_chunk',
                  messageId, content: { type: 'text', text },
                });
              }
            }
          }
          if (event.type === 'assistant') {
            if (event.uuid && assistantEvents.has(event.uuid)) return;
            if (event.uuid) assistantEvents.add(event.uuid);
            const usage = event.message?.usage;
            if (!event.parent_tool_use_id && !event.isSynthetic && count(usage?.input_tokens) != null && count(usage?.output_tokens) != null) {
              lastUsage = { usage, model: event.message.model };
              const context = readContext(state, lastUsage);
              if (context?.percentage != null) publishContext(id, context, true);
            }
            for (const [index, block] of (event.message?.content || []).entries()) {
              // Claude emits single-block assistant envelopes even when the
              // corresponding stream block is at a higher index.
              const streamIndex = event.message.content.length === 1 && event.message.id === stdoutMessage && activeBlock?.type === block.type
                ? activeBlock.index : index;
              const messageId = `${event.message.id || event.uuid || randomUUID()}:${streamIndex}`;
              if (!event.parent_tool_use_id && (block.type === 'text' || block.type === 'thinking')) {
                const snapshot = block.text || block.thinking || '';
                const previous = streamed.get(messageId) || '';
                const replace = !!previous && !snapshot.startsWith(previous) && !!snapshot;
                const text = replace ? snapshot : snapshot.slice(previous.length);
                if (completed.has(messageId)) continue;
                completed.add(messageId);
                streamed.delete(messageId);
                if (text) update({
                  sessionUpdate: block.type === 'text' ? 'agent_message_chunk' : 'agent_thought_chunk',
                  messageId, content: { type: 'text', text }, ...(replace ? { replace } : {}),
                });
                update({ sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'message_completed', messageId } } });
              }
              if (block.type === 'tool_use' && !toolsSeen.has(block.id)) {
                toolsSeen.add(block.id);
                update({ sessionUpdate: 'tool_call', toolCallId: block.id, title: block.name, status: 'in_progress', rawInput: block.input });
              }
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
        // Stored once per turn, including cancelled and failed ones.
        if (!compact && lastUsage) {
          const context = readContext(state, lastUsage, result);
          if (context?.percentage != null) publishContext(id, state.context = context);
        }
        if (result?.session_id === state.nativeId && !result.is_error) {
          // The native transcript is the fallback if the local marker cannot be written.
          try { writeFileSync(marker, '', { mode: 0o600, flag: 'wx' }); } catch {}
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
    controls.abort();
    for (const id of [...active.keys()]) forceStop(id, new Error('Claude Code 已断开'));
    sessions.clear();
    adapter.emit('exit');
  };
  adapter.settleCancelledPrompt = sessionId => forceStop(sessionId, new Error('提供商未确认停止'));
  let models = [
    { value: 'default', name: 'Claude Code 默认模型' },
    { value: 'sonnet', name: 'Claude Sonnet' },
    { value: 'opus', name: 'Claude Opus' },
    { value: 'haiku', name: 'Claude Haiku' },
  ];
  let catalog, retryCatalogAt = 0;
  function modelName(model) {
    const label = model.displayName || model.value;
    if (typeof model.resolvedModel !== 'string' || !model.resolvedModel) return label;
    const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?:-|$))?/i.exec(model.resolvedModel) || [];
    const version = major && [major, minor].filter(Boolean).join('.');
    const resolved = family ? `${family[0].toUpperCase()}${family.slice(1)} ${version}` : model.resolvedModel;
    if (model.value === 'default') return `Claude Code 默认 · ${resolved}`;
    if (version && !/\d+(?:[.-]\d+)?/.test(label)) return resolved;
    return label;
  }
  function discoverModels() {
    if (Date.now() < retryCatalogAt) return;
    catalog ||= control('initialize').then(data => {
      if (!Array.isArray(data?.models)) throw new Error('Claude Code 未提供模型列表');
      const choices = data.models.filter(model => typeof model?.value === 'string' && model.value).map(model => ({
        value: model.value,
        name: modelName(model),
        resolvedModel: model.resolvedModel,
        isDefault: model.value === 'default',
        efforts: model.supportsEffort
          ? ['auto', ...(Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels : []).filter(value => value !== 'auto' && Object.hasOwn(effortLabels, value))]
          : [],
      }));
      if (!choices.length) throw new Error('Claude Code 未提供模型列表');
      models = choices;
    }).catch(() => { catalog = undefined; retryCatalogAt = Date.now() + 60000; });
    return catalog;
  }
  function choicesFor(model) {
    return defaultModel ? models.find(option => option.value === model)?.efforts ?? [] : effortChoices(model);
  }
  function configOptions(model, effort) {
    const options = claudeModelOptions(model, effort, choicesFor(model));
    if (defaultModel) options.unshift({ id: 'model', name: '模型', type: 'select', currentValue: model, options: models });
    return options;
  }
  let usageRequest;
  // The CLI's own query often returns no windows. Retrying right away only adds
  // requests, so fall back to the snapshot it saved on its last success.
  async function readUsage() {
    const cached = usageCacheFile && claudeCachedUsage(usageCacheFile);
    if (cached && Date.now() - cached.fetchedAt < 5 * 60000) return cached;
    let reason;
    try {
      const response = await control('get_usage');
      const data = claudeUsage(response);
      if (data) return data;
      reason = response?.rate_limits_available !== true ? '订阅额度不可用' : '额度字段为空';
    } catch (error) { reason = error.message; }
    log({ source: 'claude', event: 'usage-unavailable', reason, cached: !!cached });
    return cached || { reason };
  }
  adapter.call = async (method, params = {}) => {
    if (closed) throw new Error('Claude Code 已断开');
    const { sessionId, nativeSessionId, cwd } = params;
    if (defaultModel && method === 'account/usage') {
      usageRequest ||= readUsage().finally(() => { usageRequest = undefined; });
      const data = await usageRequest;
      return data.reason ? { success: false, message: `Claude Code 本次未返回订阅额度（${data.reason}）` } : { success: true, data };
    }
    if (defaultModel && ['fox/modelOptions', 'session/new', 'session/load'].includes(method)) {
      await discoverModels();
      if (closed) throw new Error('Claude Code 已断开');
    }
    const savedModel = method === 'session/load' && typeof params.model === 'string' && params.model;
    const model = defaultModel
      ? savedModel || [params.model, defaultModel(), 'default'].find(value => models.some(option => option.value === value)) || models[0].value
      : params.model;
    if (defaultModel && method === 'initialize') return {
      protocolVersion: 1, agentInfo: { name: 'Claude Code', protocol: 'Stream JSON' },
      agentCapabilities: {
        loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { close: {}, delete: {} },
        _meta: { fox: { extensionMethods: ['session/context', 'session/compact', 'account/usage'] } },
      },
    };
    if (defaultModel && method === 'fox/modelOptions') return { configOptions: configOptions(model, params.reasoningEffort) };
    if (method === 'session/new' || method === 'session/load') {
      if (method === 'session/load' && !nativeSessionId && !params.allowEmpty) throw new Error(defaultModel ? '此会话缺少 Claude Code 原生会话 ID，请迁移到新会话继续' : '旧 CCR 直连会话请通过新会话继续');
      const nativeId = nativeSessionId || randomUUID();
      if (!nativeSessionIdPattern.test(nativeId)) throw new Error('Claude Code 会话 ID 无效');
      const id = sessionId || nativeId;
      const binary = await resolveBinary();
      if (closed) throw new Error('Claude Code 已断开');
      sessions.set(id, { binary, nativeId, cwd, model, recoverNative: method === 'session/load', effort: params.reasoningEffort, trusted: params._meta?.kiro?.policyPreset?.includes('allow-all') === true });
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
      // Nothing known yet (e.g. after a restart) must not clear the saved figure.
      if (state.context) publishContext(sessionId, state.context);
      return { context: state.context };
    }
    if (method === 'session/set_config_option') {
      if (params.configId === 'model') {
        if (defaultModel && !models.some(option => option.value === params.value)) throw Object.assign(new Error('模型不在当前可用列表中'), { rpcRejected: true });
        if (state.model !== params.value) {
          state.effort = 'auto';
          state.context = undefined;
          publishContext(sessionId, null);
        }
        state.model = params.value;
      }
      else if (params.configId === 'reasoning_effort' && choicesFor(state.model).includes(params.value)) state.effort = params.value;
      else throw Object.assign(new Error('此 Claude 模型不支持该思考档位'), { rpcRejected: true });
      return { configOptions: configOptions(state.model, state.effort) };
    }
    if (method === 'session/prompt') return prompt(sessionId, state, params.prompt);
    if (method === 'session/compact') return prompt(sessionId, state, [{ type: 'text', text: '/compact' }], true);
    throw new Error(`Claude Code 不支持操作 ${method}`);
  };
  return adapter;
}
