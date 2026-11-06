import appInfo from '../../../shared/app-info.cjs';
import { codexContext } from '../../../shared/policies/context-usage/codex.js';
import { EventEmitter } from 'node:events';
import { createJsonLines } from '../rpc/json-lines.mjs';

const textContent = text => ({ type: 'text', text: String(text || '') });
export const codexInput = blocks => blocks.map(b => b.type === 'image' ? {type:'image',url:`data:${b.mimeType};base64,${b.data}`} : {type:'text',text:b.type === 'resource' ? b.resource.text : b.text, text_elements:[]});
const input = text => codexInput([{type:'text',text}]);
const textOf = values => (values || []).map(v => v.text || (['image','localImage'].includes(v.type) ? '[图片]' : '')).join('\n');
const terminalStatus = s => ['completed', 'failed', 'interrupted'].includes(s);

// Converts Codex items to the application's chat updates, not to the ACP wire protocol.
export function createCodexAdapter(child, { emit, permission, trustSession = () => false, notification = () => {}, log = () => {}, initialSessions = [] }) {
  const adapter = new EventEmitter();
  const aliases = new Map(), reverseAliases = new Map();
  for (const session of initialSessions) if (session.nativeSessionId && session.sessionId) { aliases.set(session.sessionId, session.nativeSessionId); reverseAliases.set(session.nativeSessionId, session.sessionId); }
  const physical = id => aliases.get(id) || id;
  const states = new Map(), turns = new Map(), approvals = new Map();
  const itemText = new Map(), toolOutput = new Map(), completedItems = new Set();
  let models = [], defaultModel, dead, modelDiscovery;
  const contextByThread = new Map();
  function publishContext(id) {
    const state = states.get(id), context = codexContext(state?.usage, state?.model);
    if (context) info(id, 'context_usage', { usagePercentage: context.percentage, context });
    return context;
  }
  const update = (sessionId, value) => emit({ sessionId, update: value });
  const info = (id, kind, values = {}) => update(id, { sessionUpdate: 'session_info_update', _meta: { fox: { kind, ...values } } });
  const modelOptions = (current, effort) => {
    const available = models.filter(m => !m.hidden);
    const value = available.some(m => m.model === current) ? current : available.find(m => m.isDefault)?.model || available[0]?.model || current || defaultModel || '';
    const model = models.find(m => m.model === value);
    const levels = (model?.supportedReasoningEfforts || []).map(e => ({ value: e.reasoningEffort, name: e.reasoningEffort, isDefault: e.reasoningEffort === model.defaultReasoningEffort, description: e.description || '' }));
    return [{ id: 'model', name: '模型', type: 'select', currentValue: value, options: models.filter(m => !m.hidden).map(m => ({ value: m.model, name: m.displayName || m.model, isDefault: m.isDefault === true, description: m.description || '' })) },
      ...(levels.length ? [{ id: 'reasoning_effort', category: 'thought_level', name: '思考深度', type: 'select', currentValue: levels.some(e => e.value === effort) ? effort : model.defaultReasoningEffort || levels[0].value, options: levels }] : [])];
  };
  function finish(id, turn) {
    const task = turns.get(id);
    if (!task || (task.turnId && turn.id !== task.turnId)) return;
    turns.delete(id); clearTimeout(task.pollTimer);
    info(id, 'turn_completion', { status: turn.status });
    if (task.compact) {
      const status = turn.status === 'completed' && task.compactionSeen ? 'summarization_completed' : turn.status === 'interrupted' ? 'summarization_cancelled' : 'summarization_failed';
      info(id, status, { error: turn.error?.message || (task.compactionSeen ? undefined : '未收到压缩完成确认') });
    }
    if (turn.status === 'failed') task.reject(new Error(turn.error?.message || task.error || 'Codex 任务失败'));
    else task.resolve({ stopReason: turn.status === 'interrupted' ? 'cancelled' : 'end_turn', status: turn.status });
    for (const [key] of itemText) if (key.startsWith(id + ':')) itemText.delete(key);
    for (const [key] of toolOutput) if (key.startsWith(id + ':')) toolOutput.delete(key);
    for (const key of completedItems) if (key.startsWith(id + ':')) completedItems.delete(key);
  }
  // Poll only as a fallback for a missing terminal notification (observed in community reports).
  function pollTask(id, task) {
    task.pollTimer = setTimeout(async () => {
      if (turns.get(id) !== task) return;
      try {
        const { thread } = await wire.request('thread/read', { threadId: physical(id), includeTurns: true });
        const found = thread.turns?.find(t => t.id === task.turnId);
        if (!task.turnId && Date.now() - task.startedAt > 120000) {
          turns.delete(id); task.reject(new Error('Codex 未确认任务启动，请重试')); return;
        }
        if (found && terminalStatus(found.status)) { task.compactionSeen ||= found.items?.some(item => item.type === 'contextCompaction'); finish(id, found); return; }
      } catch (error) { log(error.message); }
      if (turns.get(id) === task) pollTask(id, task);
    }, 30000);
    task.pollTimer.unref?.();
  }
  function messageChunk(id, itemId, kind, text, complete = false, replay = false) {
    const key = `${id}:${itemId}:${kind}`, previous = itemText.get(key) || '';
    if (complete) {
      // item/completed carries the full snapshot; avoid displaying the streamed prefix twice.
      if (text.startsWith(previous)) { const suffix = text.slice(previous.length); if (suffix) update(id, { sessionUpdate: kind, content: textContent(suffix), messageId: itemId }); }
      else update(id, { sessionUpdate: kind, content: textContent(text), messageId: itemId, replace: true });
      itemText.set(key, text);
      if (!replay) info(id, 'message_completed', { messageId: itemId });
    } else {
      itemText.set(key, previous + text);
      update(id, { sessionUpdate: kind, content: textContent(text), messageId: itemId });
    }
  }
  function itemEvent(id, item, complete, replay = false) {
    if (!item?.id) return;
    const key = `${id}:${item.id}`;
    if (complete && completedItems.has(key)) return;
    if (complete) completedItems.add(key);
    if (item.type === 'agentMessage') return messageChunk(id, item.id, 'agent_message_chunk', item.text || '', true, replay);
    if (item.type === 'userMessage') { if (replay) update(id, { sessionUpdate: 'user_message_chunk', content: textContent(textOf(item.content)) }); return; }
    if (item.type === 'reasoning') { if (complete) messageChunk(id, item.id, 'agent_thought_chunk', [...(item.summary || []), ...(item.content || [])].join('\n'), true, replay); return; }
    if (item.type === 'contextCompaction') { if (complete && turns.get(id)) turns.get(id).compactionSeen = true; return; }
    if (['enteredReviewMode', 'exitedReviewMode', 'plan'].includes(item.type)) { if (complete) messageChunk(id, item.id, 'agent_message_chunk', item.text || '', true, replay); return; }
    let title, output;
    if (item.type === 'commandExecution') { title = item.command; output = item.aggregatedOutput ?? toolOutput.get(key) ?? ''; }
    else if (item.type === 'fileChange') { title = '文件修改'; output = (item.changes || []).map(c => `${c.path}\n${c.diff || ''}`).join('\n\n'); }
    else if (item.type === 'mcpToolCall') { title = `${item.server} · ${item.tool}`; output = JSON.stringify(item.result || item.error || item.arguments || {}, null, 2); }
    else if (item.type === 'webSearch') { title = '搜索'; output = item.query || JSON.stringify(item.action || {}); }
    else if (item.type === 'dynamicToolCall') { title = item.tool; output = JSON.stringify(item.contentItems || item.arguments || {}, null, 2); }
    else { if (complete) { title = item.type; output = JSON.stringify(item, null, 2); } else return; }
    update(id, { sessionUpdate: 'tool_call_update', toolCallId: item.id, title, status: ['failed','declined'].includes(item.status) ? 'failed' : complete ? 'completed' : 'in_progress', content: [textContent(output)] });
  }
  const wire = createJsonLines(child, msg => {
    const p = msg.params || {}, id = reverseAliases.get(p.threadId) || p.threadId;
    if (msg.id != null) {
      if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(msg.method)) {
        approvals.set(String(msg.id), msg.id);
        if (trustSession(id)) { wire.respond(msg.id, { decision: 'accept' }); approvals.delete(String(msg.id)); }
        else permission({ id: msg.id, params: { sessionId: id, toolCall: { title: p.command || p.reason || '文件修改' }, options: [{ optionId: 'accept', name: '允许一次', kind: 'allow_once' }, { optionId: 'decline', name: '拒绝', kind: 'reject_once' }] } });
      } else if (msg.method === 'item/tool/requestUserInput') {
        approvals.set(String(msg.id), { id: msg.id, questions: p.questions });
        permission({ id: msg.id, params: { sessionId: id, questions: p.questions } });
      } else wire.reject(msg.id, `当前界面未支持 Codex 请求 ${msg.method}`);
      return;
    }
    notification(msg.method, p);
    if (msg.method === 'turn/started') { const task = turns.get(id); if (task) task.turnId = p.turn.id; return; }
    if (msg.method === 'turn/completed') { finish(id, p.turn); return; }
    if (msg.method === 'error') { if (turns.get(id)) turns.get(id).error = p.error?.message; log(p.error?.message || 'Codex 错误'); return; }
    if (msg.method === 'item/agentMessage/delta') return messageChunk(id, p.itemId, 'agent_message_chunk', p.delta || '');
    if (['item/reasoning/summaryTextDelta', 'item/reasoning/textDelta'].includes(msg.method)) return messageChunk(id, p.itemId, 'agent_thought_chunk', p.delta || '');
    if (msg.method === 'item/commandExecution/outputDelta') {
      const key = `${id}:${p.itemId}`, output = (toolOutput.get(key) || '') + (p.delta || ''); toolOutput.set(key, output);
      update(id, { sessionUpdate: 'tool_call_update', toolCallId: p.itemId, outputDelta: p.delta || '' }); return;
    }
    if (msg.method === 'item/started' || msg.method === 'item/completed') { if (msg.method === 'item/completed' || !['agentMessage','reasoning'].includes(p.item?.type)) itemEvent(id, p.item, msg.method === 'item/completed'); return; }
    if (msg.method === 'thread/tokenUsage/updated') {
      const usage = p.tokenUsage;
      contextByThread.set(p.threadId, usage);
      if (states.has(id)) { states.get(id).usage = usage; publishContext(id); }
    }
  });
  child.once('error', disconnect); child.once('exit', () => disconnect(new Error('Codex 连接已断开')));
  function disconnect(error) {
    if (dead) return;
    dead = error;
    for (const task of turns.values()) { clearTimeout(task.pollTimer); task.reject(error); }
    turns.clear(); adapter.emit('exit');
  }
  adapter.kill = signal => child.kill(signal);
  adapter.answerPermission = (requestId, outcome) => {
    const raw = approvals.get(String(requestId)); if (raw === undefined) return;
    approvals.delete(String(requestId));
    if (typeof raw === 'object') { wire.respond(raw.id, { answers: Object.fromEntries(raw.questions.map(q => [q.id, { answers: Array.isArray(outcome.answers?.[q.id]?.answers) ? outcome.answers[q.id].answers.filter(a => typeof a === 'string') : [] }])) }); return; }
    wire.respond(raw, { decision: outcome.outcome === 'selected' ? outcome.optionId : 'cancel' });
  };
  adapter.request = wire.request;
  function discoverModels() {
    if (modelDiscovery) return modelDiscovery;
    modelDiscovery = (async () => {
      const found = []; let cursor;
      do {
        const r = await wire.request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) }, 10000);
        found.push(...r.data); cursor = r.nextCursor;
      } while (cursor);
      models = found;
      notification('fox/modelOptions', { configOptions: modelOptions(defaultModel) });
      for (const [sessionId, state] of states) update(sessionId, { sessionUpdate: 'config_option_update', configOptions: modelOptions(state.model, state.effort) });
    })().catch(error => {
      modelDiscovery = undefined;
      log(`模型列表加载失败：${error.message}，重新打开模型列表可重试`);
      throw error;
    });
    return modelDiscovery;
  }
  adapter.call = async (method, params = {}) => {
    if (dead) throw dead;
    const id = params.sessionId;
    if (method === 'initialize') {
      await wire.request('initialize', { clientInfo: { name: 'fox_cli_manager', title: 'Fox CLI', version: appInfo.version }, capabilities: { experimentalApi: false } });
      wire.notify('initialized');
      // Model discovery may involve a network refresh; it must not hold the connection open.
      discoverModels().catch(() => {});
      void wire.request('config/read', { includeLayers: false }, 5000).then(result => { defaultModel ||= result.config?.model || undefined; }).catch(error => log(`模型配置读取失败：${error.message}`));
      return { agentInfo: { name: 'Codex', protocol: 'App Server' }, agentCapabilities: { promptCapabilities: { image: true }, loadSession: true, sessionCapabilities: { list: {}, close: {}, delete: {} }, _meta: { fox: { extensionMethods: ['session/compact', 'session/context', 'account/usage', '_session/steer'] } } } };
    }
    if (method === 'fox/modelOptions') {
      if (params.cached) discoverModels().catch(() => {});
      else await discoverModels();
      const state = params.sessionId && states.get(params.sessionId);
      return { configOptions: modelOptions(state?.model || params.model || defaultModel, state?.effort || params.reasoningEffort) };
    }
    if (method === 'fox/setDefaultModel') {
      await discoverModels();
      if (!models.some(m => !m.hidden && m.model === params.value)) throw new Error('模型不在当前可用列表中');
      defaultModel = params.value; return { configOptions: modelOptions(defaultModel) };
    }
    if (method === 'session/new' || method === 'session/load') {
      const trusted = params._meta?.kiro?.policyPreset?.includes('allow-all') || false;
      params = { ...params, model: modelOptions(params.model || defaultModel)[0].currentValue || undefined };
      let r; try { r = await wire.request(method === 'session/new' ? 'thread/start' : 'thread/resume', { ...(id ? { threadId: params.nativeSessionId || physical(id) } : {}), cwd: params.cwd, ...((params.model || (method === 'session/new' && defaultModel)) ? { model: params.model || defaultModel } : {}), approvalPolicy: trusted ? 'never' : 'on-request', sandbox: trusted ? 'danger-full-access' : 'workspace-write', ...(id ? { excludeTurns: false } : {}) });
      } catch (error) {
        if (method !== 'session/load' || !params.allowEmpty || !/no rollout found/i.test(error.message)) throw error;
        r = await wire.request('thread/start', { cwd: params.cwd, ...(params.model ? { model: params.model } : {}), approvalPolicy: trusted ? 'never' : 'on-request', sandbox: trusted ? 'danger-full-access' : 'workspace-write' });
      }
      const sid = id || r.thread.id;
      if (id) { aliases.set(id, r.thread.id); reverseAliases.set(r.thread.id, id); }
      states.set(sid, { usage: contextByThread.get(r.thread.id), cwd: r.cwd || params.cwd, model: r.model, effort: params.reasoningEffort || r.reasoningEffort, trusted });
      if (id) for (const turn of r.thread.turns || []) for (const item of turn.items || []) itemEvent(sid, item, true, true);
      return { sessionId: sid, nativeSessionId: r.thread.id, cwd: r.cwd || params.cwd, configOptions: modelOptions(r.model, states.get(sid).effort) };
    }
    if (method === 'session/list') {
      const r = await wire.request('thread/list', { limit: 100, ...(params.cursor ? { cursor: params.cursor } : {}), sourceKinds: [], modelProviders: [] });
      return { sessions: r.data.map(t => ({ sessionId: reverseAliases.get(t.id) || t.id, title: t.name || t.preview || 'Codex 会话', cwd: t.cwd, updatedAt: new Date(t.updatedAt * 1000).toISOString() })), nextCursor: r.nextCursor };
    }
    if (method === 'session/close') { await wire.request('thread/unsubscribe', { threadId: physical(id) }); contextByThread.delete(physical(id)); states.delete(id); return {}; }
    if (method === 'session/delete') { try { await wire.request('thread/delete', { threadId: physical(id) }); } catch (error) { if (!/no rollout found|thread.*not found/i.test(error.message)) throw error; } contextByThread.delete(physical(id)); states.delete(id); return {}; }
    if (method === 'session/set_config_option') {
      if (params.configId === 'model') await discoverModels();
      const state = states.get(id); if (!state) throw new Error('会话未连接');
      const option = modelOptions(state.model, state.effort).find(o => o.id === params.configId);
      if (!option?.options.some(o => o.value === params.value)) throw new Error('当前模型不支持此选项');
      if (params.configId === 'model') { if (state.model !== params.value) { state.usage = undefined; contextByThread.delete(physical(id)); info(id, 'context_usage', { usagePercentage: null }); } state.model = params.value; state.effort = modelOptions(state.model).find(o => o.id === 'reasoning_effort')?.currentValue; }
      else state.effort = params.value;
      return { configOptions: modelOptions(state.model, state.effort) };
    }
    if (method === 'session/context') { return { usage: states.get(id)?.usage, context: publishContext(id) }; }
    if (method === 'account/usage') return { success: true, data: { provider: 'codex', ...(await wire.request('account/rateLimits/read')) } };
    if (method === '_session/steer') {
      const task = turns.get(id); if (!task?.turnId || task.compact || task.cancelled) return { queued: false, dropped: '当前没有可插话的运行任务' };
      await wire.request('turn/steer', { threadId: physical(id), expectedTurnId: task.turnId, input: params.prompt ? codexInput(params.prompt) : input(params.message) });
      update(id, { sessionUpdate: 'user_message_chunk', content: textContent(params.message) }); return { queued: true };
    }
    if (method === 'session/cancel') {
      const task = turns.get(id); if (!task) return {};
      task.cancelled = true;
      if (task.turnId) await wire.request('turn/interrupt', { threadId: physical(id), turnId: task.turnId });
      return {};
    }
    if (method === 'session/prompt' || method === 'session/compact') {
      if (turns.has(id)) throw new Error('会话已有运行任务');
      let resolve, reject;
      const completion = new Promise((a,b) => { resolve=a; reject=b; });
      // Attach a handler before awaiting the RPC to avoid an unhandled early failure.
      completion.catch(() => {});
      const task = { resolve, reject, startedAt: Date.now(), compact: method === 'session/compact' }; turns.set(id, task);
      try {
        const r = await wire.request(task.compact ? 'thread/compact/start' : 'turn/start', task.compact ? { threadId: physical(id) } : { threadId: physical(id), input: codexInput(params.prompt), model: states.get(id)?.model, effort: modelOptions(states.get(id)?.model, states.get(id)?.effort).find(o => o.id === 'reasoning_effort')?.currentValue });
        if (turns.get(id) === task) {
          task.turnId ||= r.turn?.id;
          if (task.cancelled && task.turnId) await wire.request('turn/interrupt', { threadId: physical(id), turnId: task.turnId });
          pollTask(id, task);
        }
        const result = await completion;
        return task.compact ? { compacted: result.status === 'completed' && task.compactionSeen === true } : result;
      } catch (error) { if (turns.get(id) === task) turns.delete(id); clearTimeout(task.pollTimer); throw error; }
    }
    throw new Error(`Codex 不支持操作 ${method}`);
  };
  return adapter;
}
