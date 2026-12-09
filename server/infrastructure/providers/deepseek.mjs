import { createOutputProgress, estimateOutputTokens } from '../../../shared/policies/output-progress.js';
import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';
import { contextPacket } from '../../../shared/policies/context-usage/common.js';
import { deepseekContext } from '../../../shared/policies/context-usage/adapters/deepseek.js';
import { EventEmitter } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../persistence/json.mjs';
import { deepseekTransport, deepseekEvents } from './deepseek-http.mjs';
import { deepseekTools, executeDeepseekTool } from './deepseek-tools.mjs';
import { fadeHistory, layerHistory, needsLayering } from './deepseek-memory.mjs';
import { createPageStore } from './deepseek-pages.mjs';

export const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-v4-pro'];
const text = value => ({ type: 'text', text: value });
const reject = message => Object.assign(new Error(message), { rpcRejected: true });
export function createDeepseekAdapter({ apiKey, directory, proxy, emit, permission, trustSession = () => false, request: suppliedRequest }) {
  if (!apiKey) throw new Error('请先设置 DeepSeek API Key');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const transport = suppliedRequest ? { request: suppliedRequest, close() {} } : deepseekTransport({ apiKey, proxy });
  const child = new EventEmitter(), states = new Map(), active = new Map(), approvals = new Map();
  let closed = false;
  const update = (sessionId, update) => emit({ sessionId, update });
  const info = (id, kind, values = {}) => update(id, { sessionUpdate: 'session_info_update', _meta: { fox: { kind, ...values } } });
  function file(id) { if (!/^[0-9a-f-]{36}$/.test(id || '')) throw reject('无效会话 ID'); return path.join(directory, `${id}.json`); }
  function state(id) {
    if (!states.has(id)) {
      const saved = readJson(file(id), null);
      if (!saved) throw reject('当前账号没有此会话');
      // A process may stop after recording a tool call but before its result.
      // Close missing results as interrupted; never execute them again during recovery.
      const repaired = [];
      for (let i = 0; i < saved.messages.length; i++) {
        const message = saved.messages[i]; repaired.push(message);
        if (!message.tool_calls) continue;
        const results = []; let j = i + 1;
        while (saved.messages[j]?.role === 'tool') results.push(saved.messages[j++]);
        repaired.push(...results);
        for (const call of message.tool_calls) if (!results.some(result => result.tool_call_id === call.id)) repaired.push({ role: 'tool', tool_call_id: call.id, content: 'Interrupted; execution outcome unknown. Check current state before repeating any action.' });
        i = j - 1;
      }
      saved.messages = repaired; states.set(id, saved);
    }
    return states.get(id);
  }
  const pages = id => createPageStore(file(id).replace(/\.json$/, '.pages'));
  const save = id => writeJson(file(id), state(id));
  const options = s => [
    { id: 'model', name: '模型', type: 'select', currentValue: s.model, options: DEEPSEEK_MODELS.map(value => ({ value, name: value })) },
    { id: 'reasoning_effort', category: 'thought_level', name: '思考深度', type: 'select', currentValue: s.effort, options: ['none', 'low', 'high', 'max'].map(value => ({ value, name: value })) },
  ];
  const session = (id, s) => ({ sessionId: id, cwd: s.cwd, configOptions: options(s) });
  function publishContext(id) {
    const s = state(id);
    const context = s.context || null;
    emit(contextPacket(id, context));
    return context;
  }
  // Process ownership outlives individual replies. Only explicit cancellation,
  // session disposal or adapter shutdown ends a session's command scope.
  const processScopes = new Map();
  function processSignal(id) {
    if (!processScopes.has(id)) processScopes.set(id, new AbortController());
    return processScopes.get(id).signal;
  }
  function stopProcesses(id) {
    processScopes.get(id)?.abort();
    processScopes.delete(id);
  }
  async function authorize(id, call, signal) {
    if (signal.aborted) return false;
    if (trustSession(id)) return true;
    return await new Promise(resolve => {
      const requestId = randomUUID();
      const aborted = () => { approvals.delete(requestId); resolve(false); };
      signal.addEventListener('abort', aborted, { once: true });
      approvals.set(requestId, outcome => { signal.removeEventListener('abort', aborted); resolve(outcome?.optionId === 'accept'); });
      permission({ id: requestId, params: { sessionId: id, toolCall: { title: `${call.function.name}: ${call.function.arguments}` }, options: [{ optionId: 'accept', name: '允许一次', kind: 'allow_once' }, { optionId: 'decline', name: '拒绝', kind: 'reject_once' }] } });
    });
  }
  async function completion(s, messages, signal, onDelta, tools = true, progress) {
    s.lastRequestAt = Date.now();
    const response = await transport.request('/chat/completions', {
      model: s.model, messages, stream: true, stream_options: { include_usage: true }, reasoning_effort: s.effort,
      ...(tools ? { tools: deepseekTools } : {}),
    }, signal);
    const message = { role: 'assistant', content: '', reasoning_content: '' }, calls = new Map();
    let finish, usage;
    for await (const event of deepseekEvents(response)) {
      if (event.error) throw new Error(event.error.message || 'DeepSeek 流式响应失败');
      usage = event.usage || usage;
      const choice = event.choices?.[0], delta = choice?.delta || {};
      progress?.add(estimateOutputTokens([delta.content, delta.reasoning_content, ...(delta.tool_calls || []).map(call => call.function?.arguments)].join('')));
      if (delta.content) { message.content += delta.content; onDelta?.('agent_message_chunk', delta.content); }
      if (delta.reasoning_content) { message.reasoning_content += delta.reasoning_content; onDelta?.('agent_thought_chunk', delta.reasoning_content); }
      for (const fragment of delta.tool_calls || []) {
        const call = calls.get(fragment.index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (fragment.id) call.id = fragment.id;
        call.function.name += fragment.function?.name || ''; call.function.arguments += fragment.function?.arguments || '';
        calls.set(fragment.index, call);
      }
      finish = choice?.finish_reason || finish;
    }
    if (!finish || ['insufficient_system_resource', 'aborted', 'content_filter'].includes(finish)) throw new Error(`DeepSeek 回复未完成：${finish || '连接中断'}`);
    if ((finish === 'length' && calls.size) || (finish === 'tool_calls' && !calls.size)) throw new Error('DeepSeek 工具调用未完整返回，未执行工具');
    if (calls.size) message.tool_calls = [...calls.values()];
    return { message, usage, finish };
  }
  // Runs between turns only. A failed summary leaves the history as it was.
  async function age(id, s, signal) {
    try {
      const layered = await layerHistory(s.messages, async (history, instruction) => {
        const { message, finish } = await completion(s, [...history, { role: 'user', content: instruction }], signal, null, false);
        if (!message.content || finish !== 'stop') throw new Error('记忆摘要未完整返回');
        return message.content;
      }, pages(id));
      // Summarised history may have lost mounted-tool notes; let Fox send them again.
      if (layered !== s.messages) { s.messages = layered; info(id, 'summarization_completed'); }
    } catch (error) { if (signal.aborted) throw error; }
  }
  async function run(id, compact, prompt) {
    const s = state(id);
    if (active.has(id)) throw reject('当前会话正在执行');
    const controller = new AbortController(); active.set(id, controller);
    const signal = controller.signal;
    let before = s.messages.length;
    let appended = false;
    try {
      if (compact) {
        const { message, finish } = await completion(s, [...s.messages, { role: 'user', content: 'Summarize this conversation for continuation. Preserve user requirements, completed work, paths and remaining tasks. Return only the summary.' }], signal, null, false);
        if (!message.content || finish !== 'stop') throw new Error('压缩未完整完成');
        s.messages = [{ role: 'system', content: `Previous conversation summary:\n${message.content}` }]; delete s.pendingInput; delete s.context; save(id);
        publishContext(id);
        info(id, 'summarization_completed', { conversationSummary: message.content });
        return { compacted: true };
      }
      const content = (prompt || []).map(block => block.type === 'image' ? { type: 'image_url', image_url: { url: `data:${block.mimeType};base64,${block.data}` } } : { type: 'text', text: block.text || block.resource?.text || '' });
      if (s.model !== 'deepseek-flash' && content.some(part => part.type === 'image_url')) throw reject('图片对话请选择 DeepSeek Flash');
      const inputKey = createHash('sha256').update(JSON.stringify(content)).digest('hex');
      // Manual recovery of the same failed turn resumes after recorded tools,
      // rather than appending its user instruction and executing the work twice.
      if (s.pendingInput !== inputKey) { s.messages = fadeHistory(s.messages, pages(id), { idle: Date.now() - (s.lastRequestAt || 0) }); if (needsLayering(s.messages)) await age(id, s, signal); before = s.messages.length; s.messages.push({ role: 'user', content }); appended = true; }
      s.pendingInput = inputKey; save(id);
      // Continue tool results until the model finishes or the user stops.
      let outputTokens = 0, hasOutputTokens = false;
      const progress = createOutputProgress(tokens => info(id, 'output_progress', { tokens }));
      while (true) {
        signal.throwIfAborted();
        const messageId = randomUUID();
        const { message, usage, finish } = await completion(s, s.messages, signal, (kind, value) => update(id, { sessionUpdate: kind, messageId: kind === 'agent_thought_chunk' ? `${messageId}:thought` : messageId, content: text(value) }), true, progress);
        progress.finish(usage?.completion_tokens);
        if (Number.isFinite(usage?.completion_tokens) && usage.completion_tokens >= 0) { outputTokens += usage.completion_tokens; hasOutputTokens = true; }
        // Latest request only: total includes this request's input (including cache hits)
        // and output, never the sum of earlier tool rounds or turns.
        s.context = deepseekContext(usage, s.model);
        s.messages.push(message); save(id);
        info(id, 'message_completed', { messageId: `${messageId}:thought` });
        info(id, 'message_completed', { messageId });
        publishContext(id);
        if (!message.tool_calls?.length) { delete s.pendingInput; save(id); info(id, 'turn_completion', { status: 'completed', ...(hasOutputTokens ? { outputTokens } : {}) }); return { stopReason: finish === 'length' ? 'max_tokens' : 'end_turn' }; }
        for (const call of message.tool_calls) {
          update(id, { sessionUpdate: 'tool_call', toolCallId: call.id, title: call.function.name, status: 'pending', rawInput: call.function.arguments });
          let output, status = 'completed';
          try {
            if (!await authorize(id, call, signal)) throw new Error('用户拒绝执行');
            signal.throwIfAborted();
            output = await executeDeepseekTool(call.function.name, JSON.parse(call.function.arguments), s.cwd, signal, processSignal(id));
          } catch (error) { output = error.message; status = 'failed'; }
          s.messages.push({ role: 'tool', tool_call_id: call.id, content: output }); save(id);
          update(id, { sessionUpdate: 'tool_call_update', toolCallId: call.id, title: call.function.name, status, content: [text(output)] });
        }
      }
    } catch (error) {
      // Only a definite rejection before any assistant result can roll back this input.
      if (!compact && appended && error.rpcRejected && s.messages.length === before + 1) { s.messages.length = before; delete s.pendingInput; save(id); }
      if (signal.aborted && !(error instanceof UnconfirmedResultError)) return compact ? { compacted: false, stopReason: 'cancelled' } : { stopReason: 'cancelled' };
      throw error;
    } finally { active.delete(id); }
  }
  child.call = async (method, p = {}) => {
    if (closed) throw new Error('DeepSeek 已断开');
    if (method === 'initialize') return { protocolVersion: 1, agentInfo: { name: 'DeepSeek API' }, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { list: {}, delete: {}, close: {} }, _meta: { fox: { extensionMethods: ['session/compact', 'session/context', 'account/usage'] } } } };
    if (method === 'fox/modelOptions') return { configOptions: options({ model: p.model || DEEPSEEK_MODELS[0], effort: p.reasoningEffort || 'high' }) };
    if (method === 'session/new') {
      const id = randomUUID(), model = p.model || p._meta?.kiro?.modelId || DEEPSEEK_MODELS[0];
      if (!DEEPSEEK_MODELS.includes(model)) throw reject('不支持的 DeepSeek 模型');
      const effort = ({ minimal: 'low', medium: 'high', xhigh: 'high', ultra: 'max' })[p.reasoningEffort] || p.reasoningEffort || 'high';
      if (!['none', 'low', 'high', 'max'].includes(effort)) throw reject('不支持的 DeepSeek 思考深度');
      states.set(id, { cwd: p.cwd, model, effort, messages: [] }); save(id); return session(id, state(id));
    }
    if (method === 'session/list') return { sessions: [] }; // Fox owns discovery; API has no remote session IDs.
    if (method === 'account/usage') {
      const response = await transport.request('/user/balance', undefined, AbortSignal.timeout(20000));
      let body = ''; for await (const chunk of response) body += chunk;
      return { success: true, data: { provider: 'deepseek', ...JSON.parse(body) } };
    }
    if (method === 'session/cancel') { active.get(p.sessionId)?.abort(); stopProcesses(p.sessionId); return {}; }
    if (method === 'session/close') { active.get(p.sessionId)?.abort(); stopProcesses(p.sessionId); states.delete(p.sessionId); return {}; }
    if (method === 'session/delete') { if (active.has(p.sessionId)) throw reject('会话正在执行'); stopProcesses(p.sessionId); fs.rmSync(file(p.sessionId), { force: true }); pages(p.sessionId).drop(); states.delete(p.sessionId); return {}; }
    const s = state(p.sessionId);
    if (method === 'session/load') { publishContext(p.sessionId); return session(p.sessionId, s); }
    if (method === 'session/context') return { context: publishContext(p.sessionId) };
    if (method === 'session/set_config_option') {
      if (active.has(p.sessionId)) throw reject('请等待当前任务完成');
      if (p.configId === 'model' && DEEPSEEK_MODELS.includes(p.value)) {
        if (p.value !== 'deepseek-flash' && s.messages.some(m => Array.isArray(m.content) && m.content.some(part => part.type === 'image_url'))) throw reject('此会话包含图片，请使用 DeepSeek Flash');
        if (s.model !== p.value) { delete s.context; }
        s.model = p.value;
        publishContext(p.sessionId);
      }
      else if (p.configId === 'reasoning_effort' && ['none', 'low', 'high', 'max'].includes(p.value)) s.effort = p.value;
      else throw reject('配置选项无效');
      save(p.sessionId); return { configOptions: options(s) };
    }
    if (method === 'session/prompt') return run(p.sessionId, false, p.prompt);
    if (method === 'session/compact') return run(p.sessionId, true);
    throw reject(`DeepSeek 不支持 ${method}`);
  };
  child.answerPermission = (id, outcome) => { const answer = approvals.get(String(id)); approvals.delete(String(id)); answer?.(outcome); };
  child.kill = () => { if (closed) return; closed = true; for (const id of processScopes.keys()) stopProcesses(id); for (const controller of active.values()) controller.abort(); for (const answer of approvals.values()) answer({}); approvals.clear(); transport.close(); child.exitCode = 0; child.emit('exit', 0); };
  return child;
}
