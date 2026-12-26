import { expertToolVersion } from '../../../shared/contracts/expert.js';
import { expertTool } from '../../domain/expert-tool.mjs';
import { speedOptions, speedOption, STANDARD_SPEED } from '../../../shared/policies/speed.js';
import { createOutputProgress, estimateOutputTokens } from '../../../shared/policies/output-progress.js';
import appInfo from '../../../shared/app-info.cjs';
import { backgroundTaskName, backgroundTaskDescription, backgroundTaskSchema } from '../../../shared/contracts/background-task.js';
import { addRequestUsage } from '../../../shared/policies/context-usage/request-usage.js';
import { codexContext, codexRequestUsage } from '../../../shared/policies/context-usage/adapters/codex.js';
import { contextPacket } from '../../../shared/policies/context-usage/common.js';
import { EventEmitter } from 'node:events';
import { createJsonLines } from '../rpc/json-lines.mjs';
import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';

const backgroundNamespace = 'fox_background';
const textContent = text => ({ type: 'text', text: String(text || '') });
export const codexInput = blocks => blocks.map(b => b.type === 'image' ? {type:'image',url:`data:${b.mimeType};base64,${b.data}`} : {type:'text',text:b.type === 'resource' ? b.resource.text : b.text, text_elements:[]});
const input = text => codexInput([{type:'text',text}]);
const textOf = values => (values || []).map(v => v.text || (['image','localImage'].includes(v.type) ? '[图片]' : '')).join('\n');

// Converts Codex items to the application's chat updates, not to the ACP wire protocol.
export function createCodexAdapter(child, { emit, permission, trustSession = () => false, notification = () => {}, log = () => {}, initialSessions = [], cwd, discoverGatewayModels, startBackgroundTask, callExpert }) {
  const adapter = new EventEmitter();
  adapter.spawnfile = child.spawnfile;
  const aliases = new Map(), reverseAliases = new Map();
  for (const session of initialSessions) if (session.nativeSessionId && session.sessionId) { aliases.set(session.sessionId, session.nativeSessionId); reverseAliases.set(session.nativeSessionId, session.sessionId); }
  const physical = id => aliases.get(id) || id;
  const states = new Map(), turns = new Map(), approvals = new Map();
  const itemText = new Map(), toolOutput = new Map(), completedItems = new Set();
  let models = [], defaultModel, dead, modelDiscovery, configReady, gatewayCatalog = false, refreshAfter = 0;
  const contextByThread = new Map();
  const dynamicTools = [];
  if (startBackgroundTask) dynamicTools.push({ type: 'namespace', name: backgroundNamespace, description: 'Fox managed background tasks',
    tools: [{ type: 'function', name: backgroundTaskName, description: backgroundTaskDescription,
      inputSchema: backgroundTaskSchema, deferLoading: true }] });
  if (callExpert) dynamicTools.push({ type: 'namespace', name: 'fox_experts', description: 'Fox session experts',
    tools: [{ type: 'function', ...expertTool, deferLoading: true }] });
  function publishContext(id) {
    const state = states.get(id), task = turns.get(id);
    const context = codexContext(state?.usage, state?.model, task ? task.usage : state?.turnUsage);
    if (context) emit(contextPacket(id, context));
    return context;
  }
  const update = (sessionId, value) => emit({ sessionId, update: value });
  const info = (id, kind, values = {}) => update(id, { sessionUpdate: 'session_info_update', _meta: { fox: { kind, ...values } } });
  // "default" is explicit standard speed. Omitting the tier would inherit a /fast choice saved in config.toml.
  const serviceTier = (model, speed) => {
    const value = speedOption(modelOptions(model, undefined, speed))?.currentValue;
    return value && value !== STANDARD_SPEED ? value : 'default';
  };
  const modelOptions = (current, effort, speed) => {
    const available = models.filter(m => !m.hidden);
    const value = available.some(m => m.model === current) ? current : available.find(m => m.isDefault)?.model || available[0]?.model || current || defaultModel || '';
    const model = models.find(m => m.model === value);
    const levels = (model?.supportedReasoningEfforts || []).map(e => ({ value: e.reasoningEffort, name: e.reasoningEffort, isDefault: e.reasoningEffort === model.defaultReasoningEffort, description: e.description || '' }));
    return [{ id: 'model', name: '模型', type: 'select', currentValue: value, options: models.filter(m => !m.hidden).map(m => ({ value: m.model, name: m.displayName || m.model, isDefault: m.isDefault === true, description: m.description || '' })) },
      ...(levels.length ? [{ id: 'reasoning_effort', category: 'thought_level', name: '思考深度', type: 'select', currentValue: levels.some(e => e.value === effort) ? effort : model.defaultReasoningEffort || levels[0].value, options: levels }] : []),
      // Relay models keep the upstream's own tier; Codex metadata does not apply to them.
      ...(gatewayCatalog ? [] : speedOptions(model?.serviceTiers, speed))];
  };
  async function interrupt(id, task) {
    if (!task.turnId || task.interruptSent) return;
    task.interruptSent = true;
    try { await wire.request('turn/interrupt', { threadId: physical(id), turnId: task.turnId }, 5000); }
    catch (error) { task.interruptSent = false; throw error; }
  }
  function finish(id, turn) {
    const task = turns.get(id);
    if (!task || (task.turnId && turn.id !== task.turnId)) return;
    turns.delete(id);
    task.abort.abort();
    const state = states.get(id);
    if (state) state.turnUsage = task.usage;
    const lastOutput = task.usage?.output;
    const outputTokens = Number.isFinite(lastOutput) && lastOutput >= 0 ? lastOutput : undefined;
    info(id, 'turn_completion', { status: turn.status, ...(outputTokens != null ? { outputTokens } : {}) });
    if (task.compact) {
      const status = turn.status === 'completed' && task.compactionSeen ? 'summarization_completed' : turn.status === 'interrupted' ? 'summarization_cancelled' : 'summarization_failed';
      info(id, status, { error: turn.error?.message || (task.compactionSeen ? undefined : '未收到压缩完成确认') });
    }
    if (turn.status === 'failed') task.reject(new Error(turn.error?.message || task.error || 'Codex 任务失败'));
    else task.resolve({ stopReason: turn.status === 'interrupted' ? 'cancelled' : 'end_turn', status: turn.status, ...(task.compactionSeen && { compacted: true }) });
    for (const [key] of itemText) if (key.startsWith(id + ':')) itemText.delete(key);
    for (const [key] of toolOutput) if (key.startsWith(id + ':')) toolOutput.delete(key);
    for (const key of completedItems) if (key.startsWith(id + ':')) completedItems.delete(key);
  }
  function completeCompaction(id) {
    const task = turns.get(id);
    if (task?.compactionSeen) return;
    if (task) task.compactionSeen = true;
    if (task?.compact) finish(id, { id: task.turnId, status: 'completed' });
    else info(id, 'summarization_completed');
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
    if (item.type === 'contextCompaction') {
      // Both manual and automatic compaction finish at the item boundary.
      // Automatic compaction confirms its own completion without ending a prompt.
      if (complete && !replay) completeCompaction(id);
      return;
    }
    if (['enteredReviewMode', 'exitedReviewMode', 'plan'].includes(item.type)) { if (complete) messageChunk(id, item.id, 'agent_message_chunk', item.text || '', true, replay); return; }
    let title, output;
    if (item.type === 'commandExecution') { title = item.command; output = item.aggregatedOutput ?? toolOutput.get(key) ?? ''; }
    else if (item.type === 'fileChange') { title = '文件修改'; output = (item.changes || []).map(c => `${c.path}\n${c.diff || ''}`).join('\n\n'); }
    else if (item.type === 'mcpToolCall') { title = `${item.server} · ${item.tool}`; output = JSON.stringify(item.result || item.error || item.arguments || {}, null, 2); }
    else if (item.type === 'webSearch') { title = '搜索'; output = item.query || JSON.stringify(item.action || {}); }
    else if (item.type === 'dynamicToolCall') { title = item.tool; output = JSON.stringify(item.contentItems || item.arguments || {}, null, 2); }
    else { if (complete) { title = item.type; output = JSON.stringify(item, null, 2); } else return; }
    update(id, { sessionUpdate: 'tool_call_update', toolCallId: item.id, title,
      ...(item.type === 'commandExecution' && item.cwd && { cwd: item.cwd }),
      ...(item.type === 'fileChange' && { locations: (item.changes || []).map(({ path }) => ({ path })) }),
      status: ['failed','declined'].includes(item.status) ? 'failed' : complete ? 'completed' : 'in_progress', content: [textContent(output)] });
  }
  function progressFor(id) {
    const task = turns.get(id);
    if (!task || task.compact) return;
    return task.progress ||= createOutputProgress(tokens => info(id, 'output_progress', { tokens }));
  }
  const wire = createJsonLines(child, msg => {
    const p = msg.params || {}, id = reverseAliases.get(p.threadId) || p.threadId;
    if (msg.id != null) {
      if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(msg.method)) {
        approvals.set(String(msg.id), msg.id);
        if (trustSession(id)) { wire.respond(msg.id, { decision: 'accept' }); approvals.delete(String(msg.id)); }
        else permission({ id: msg.id, params: { sessionId: id, toolCall: { title: p.command || p.reason || '文件修改' }, options: [{ optionId: 'accept', name: '允许一次', kind: 'allow_once' }, { optionId: 'decline', name: '拒绝', kind: 'reject_once' }] } });
      } else if (msg.method === 'item/tool/call' && p.namespace === 'fox_experts' && p.tool === expertTool.name && callExpert) {
        const task = turns.get(id);
        const answer = (success, text) => wire.respond(msg.id, { success, contentItems: [{ type: 'inputText', text }] });
        if (!task?.turnId || task.turnId !== p.turnId || task.cancelled || !trustSession(id)) answer(false, '专家调用未授权');
        else void Promise.resolve().then(() => callExpert(id, p.arguments, task.abort.signal))
          .then(result => answer(true, JSON.stringify(result)), error => answer(false, error.message));
      } else if (msg.method === 'item/tool/call' && p.tool === backgroundTaskName && p.namespace === backgroundNamespace && startBackgroundTask) {
        const task = turns.get(id);
        const valid = task?.turnId && task.turnId === p.turnId && !task.cancelled && states.get(id)?.foxBackgroundTool && trustSession(id);
        const answer = (success, text) => wire.respond(msg.id, { success, contentItems: [{ type: 'inputText', text }] });
        if (!valid) answer(false, '当前轮次未授权登记后台任务');
        else void Promise.resolve().then(() => startBackgroundTask(id, p.arguments, task.abort.signal))
          .then(result => answer(true, JSON.stringify(result)), error => answer(false, error.message || '后台任务登记失败'));
      } else if (msg.method === 'item/tool/requestUserInput') {
        approvals.set(String(msg.id), { id: msg.id, questions: p.questions });
        permission({ id: msg.id, params: { sessionId: id, questions: p.questions } });
      } else wire.reject(msg.id, `当前界面未支持 Codex 请求 ${msg.method}`);
      return;
    }
    notification(msg.method, p);
    if (msg.method === 'turn/started') {
      const task = turns.get(id);
      if (!task) return;
      task.turnId = p.turn.id;
      if (task.cancelled) void interrupt(id, task).catch(error => log(error.message));
      return;
    }
    if (msg.method === 'turn/completed') { finish(id, p.turn); return; }
    // Older App Server versions confirm compaction without the item lifecycle.
    if (msg.method === 'thread/compacted') {
      completeCompaction(id);
      return;
    }
    if (msg.method === 'error') { if (turns.get(id)) turns.get(id).error = p.error?.message; log(p.error?.message || 'Codex 错误'); return; }
    if (['item/agentMessage/delta', 'item/reasoning/summaryTextDelta', 'item/reasoning/textDelta'].includes(msg.method)) progressFor(id)?.add(estimateOutputTokens(p.delta));
    if (msg.method === 'item/agentMessage/delta') return messageChunk(id, p.itemId, 'agent_message_chunk', p.delta || '');
    if (['item/reasoning/summaryTextDelta', 'item/reasoning/textDelta'].includes(msg.method)) return messageChunk(id, p.itemId, 'agent_thought_chunk', p.delta || '');
    if (msg.method === 'item/commandExecution/outputDelta') {
      const key = `${id}:${p.itemId}`, output = (toolOutput.get(key) || '') + (p.delta || ''); toolOutput.set(key, output);
      update(id, { sessionUpdate: 'tool_call_update', toolCallId: p.itemId, outputDelta: p.delta || '' }); return;
    }
    if (msg.method === 'item/started' || msg.method === 'item/completed') { if (msg.method === 'item/completed' || !['agentMessage','reasoning'].includes(p.item?.type)) itemEvent(id, p.item, msg.method === 'item/completed'); return; }
    if (msg.method === 'thread/tokenUsage/updated') {
      const usage = p.tokenUsage;
      // A repeated snapshot of the same model call must not be counted twice.
      const task = turns.get(id);
      const changed = usage?.total?.totalTokens !== contextByThread.get(p.threadId)?.total?.totalTokens;
      if (task && (!p.turnId || !task.turnId || task.turnId === p.turnId) && changed) {
        task.usage = addRequestUsage(task.usage, codexRequestUsage(usage?.last));
        if (Number.isFinite(usage?.last?.outputTokens)) progressFor(id)?.finish(usage.last.outputTokens);
      }
      contextByThread.set(p.threadId, usage);
      if (states.has(id)) { states.get(id).usage = usage; publishContext(id); }
    }
  });
  child.once('error', disconnect); child.once('exit', () => disconnect(new Error('Codex 连接已断开')));
  function disconnect(error) {
    if (dead) return;
    dead = error;
    for (const task of turns.values()) { task.abort.abort(); task.reject(new UnconfirmedResultError(error)); }
    turns.clear(); adapter.emit('exit');
  }
  adapter.kill = (signal = 'SIGTERM') => {
    wire.close(new Error('Codex 连接已断开'));
    disconnect(new Error('Codex 连接已断开'));
    child.kill(signal);
    if (signal !== 'SIGKILL') setTimeout(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL'); }, 3000).unref();
  };
  adapter.settleCancelledPrompt = sessionId => {
    const task = turns.get(sessionId);
    if (!task) return false;
    task.unconfirmed = true;
    task.abort.abort();
    task.reject(new UnconfirmedResultError('提供商未确认停止'));
    return true;
  };
  adapter.answerPermission = (requestId, outcome) => {
    const raw = approvals.get(String(requestId)); if (raw === undefined) return;
    approvals.delete(String(requestId));
    if (typeof raw === 'object') { wire.respond(raw.id, { answers: Object.fromEntries(raw.questions.map(q => [q.id, { answers: Array.isArray(outcome.answers?.[q.id]?.answers) ? outcome.answers[q.id].answers.filter(a => typeof a === 'string') : [] }])) }); return; }
    wire.respond(raw, { decision: outcome.outcome === 'selected' ? outcome.optionId : 'cancel' });
  };
  adapter.request = wire.request;
  function discoverModels() {
    if (modelDiscovery && (!gatewayCatalog || Date.now() < refreshAfter)) return modelDiscovery;
    refreshAfter = Infinity;
    modelDiscovery = (async () => {
      const native = (async () => {
        const found = []; let cursor;
        do {
          const r = await wire.request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) }, 10000);
          found.push(...r.data); cursor = r.nextCursor;
        } while (cursor);
        return found;
      })();
      const [gateway, local] = await Promise.allSettled([
        discoverGatewayModels ? Promise.resolve(configReady).then(discoverGatewayModels) : null,
        native,
      ]);
      if (gateway.status === 'rejected') throw gateway.reason;
      gatewayCatalog = Array.isArray(gateway.value);
      if (!gatewayCatalog && local.status === 'rejected') throw local.reason;
      const found = local.status === 'fulfilled' ? local.value : [];
      if (gatewayCatalog) {
        const metadata = new Map(found.map(model => [model.model, model]));
        models = gateway.value.map(id => ({ ...metadata.get(id), model: id, hidden: false }));
        refreshAfter = Date.now() + 60000;
      } else models = found;
      notification('fox/modelOptions', { configOptions: modelOptions(defaultModel), ...(gatewayCatalog ? { gatewayCatalog: true } : {}) });
      for (const [sessionId, state] of states) update(sessionId, { sessionUpdate: 'config_option_update', configOptions: modelOptions(state.model, state.effort, state.speed) });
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
      await wire.request('initialize', { clientInfo: { name: 'fox_cli_manager', title: 'Fox CLI', version: appInfo.version }, capabilities: { experimentalApi: Boolean(startBackgroundTask || callExpert) } });
      wire.notify('initialized');
      // Model discovery may involve a network refresh; it must not hold the connection open.
      configReady = wire.request('config/read', { includeLayers: false, ...(cwd ? { cwd } : {}) }, 5000).then(result => {
        defaultModel ||= result.config?.model || undefined;
        return result.config;
      }).catch(error => { log(`模型配置读取失败：${error.message}`); });
      discoverModels().catch(() => {});
      return { agentInfo: { name: 'Codex', protocol: 'App Server' }, agentCapabilities: { promptCapabilities: { image: true }, loadSession: true, sessionCapabilities: { list: {}, close: {}, delete: {} }, _meta: { fox: { extensionMethods: ['session/compact', 'session/context', 'account/usage', '_session/steer'] } } } };
    }
    if (method === 'fox/modelOptions') {
      if (params.cached) discoverModels().catch(() => {});
      else await discoverModels();
      const state = params.sessionId && states.get(params.sessionId);
      return { configOptions: modelOptions(state?.model || params.model || defaultModel, state?.effort || params.reasoningEffort, state?.speed || params.speed) };
    }
    if (method === 'fox/setDefaultModel') {
      await discoverModels();
      if (!models.some(m => !m.hidden && m.model === params.value)) throw new Error('模型不在当前可用列表中');
      defaultModel = params.value; return { configOptions: modelOptions(defaultModel) };
    }
    if (method === 'session/new' || method === 'session/load') {
      const trusted = params._meta?.kiro?.policyPreset?.includes('allow-all') || false;
      let foxBackgroundTool = Boolean(startBackgroundTask && trusted && (method === 'session/new' || params.foxBackgroundTool));
      // A resumed thread retains the schema registered at creation (true in 1.1.0).
      let foxExpertTool = callExpert && trusted && (method === 'session/new' ? expertToolVersion : params.foxExpertTool);
      params = { ...params, model: modelOptions(params.model || defaultModel)[0].currentValue || undefined };
      const threadOptions = {
        cwd: params.cwd, ...(params.model ? { model: params.model } : {}),
        serviceTier: serviceTier(params.model, params.speed),
        approvalPolicy: trusted ? 'never' : 'on-request',
        sandbox: trusted ? 'danger-full-access' : 'workspace-write',
      };
      async function startThread() {
        if (!foxBackgroundTool && !foxExpertTool) return wire.request('thread/start', threadOptions);
        try { return await wire.request('thread/start', { ...threadOptions, dynamicTools }); }
        catch (error) {
          if (!/dynamic.?tools?[^\n]*(?:experimental|unsupported|not supported)|unknown (?:field|variant)[^\n]*(?:dynamicTools|namespace)/i.test(error.message)) throw error;
          foxExpertTool = false;
          foxBackgroundTool = false;
          return wire.request('thread/start', threadOptions);
        }
      }
      let r;
      if (method === 'session/new') r = await startThread();
      else {
        try {
          r = await wire.request('thread/resume', { ...threadOptions, threadId: params.nativeSessionId || physical(id), excludeTurns: params.skipHistory === true });
        } catch (error) {
          if (!params.allowEmpty || !/no rollout found/i.test(error.message)) throw error;
          foxExpertTool = callExpert && trusted && expertToolVersion;
          foxBackgroundTool = Boolean(startBackgroundTask && trusted);
          r = await startThread();
        }
      }
      const sid = id || r.thread.id;
      if (id) { aliases.set(id, r.thread.id); reverseAliases.set(r.thread.id, id); }
      states.set(sid, { usage: contextByThread.get(r.thread.id), cwd: r.cwd || params.cwd, model: r.model, effort: params.reasoningEffort || r.reasoningEffort, speed: params.speed || STANDARD_SPEED, trusted, foxBackgroundTool });
      if (id && !params.skipHistory) for (const turn of r.thread.turns || []) for (const item of turn.items || []) itemEvent(sid, item, true, true);
      return { sessionId: sid, nativeSessionId: r.thread.id, cwd: r.cwd || params.cwd, foxBackgroundTool, ...(foxExpertTool && { foxExpertTool }), configOptions: modelOptions(r.model, states.get(sid).effort, states.get(sid).speed) };
    }
    if (method === 'session/list') {
      const r = await wire.request('thread/list', { limit: 100, ...(params.cursor ? { cursor: params.cursor } : {}), sourceKinds: [], modelProviders: [] });
      return { sessions: r.data.map(t => ({ sessionId: reverseAliases.get(t.id) || t.id, title: t.name || t.preview || 'Codex 会话', cwd: t.cwd, updatedAt: new Date(t.updatedAt * 1000).toISOString() })), nextCursor: r.nextCursor };
    }
    if (method === 'session/close') { await wire.request('thread/unsubscribe', { threadId: physical(id) }); contextByThread.delete(physical(id)); states.delete(id); return {}; }
    if (method === 'session/delete') {
      const threadId = params.nativeSessionId || physical(id);
      try { await wire.request('thread/delete', { threadId }); }
      catch (error) { if (!/no rollout found|thread.*not found/i.test(error.message)) throw error; }
      contextByThread.delete(threadId);
      states.delete(id);
      return {};
    }
    if (method === 'session/set_config_option') {
      if (params.configId === 'model') await discoverModels();
      const state = states.get(id); if (!state) throw new Error('会话未连接');
      const option = modelOptions(state.model, state.effort, state.speed).find(o => o.id === params.configId);
      if (!option?.options.some(o => o.value === params.value)) throw new Error('当前模型不支持此选项');
      if (params.configId === 'model') { if (state.model !== params.value) { state.usage = undefined; state.turnUsage = undefined; contextByThread.delete(physical(id)); emit(contextPacket(id, null)); } state.model = params.value; state.effort = modelOptions(state.model).find(o => o.id === 'reasoning_effort')?.currentValue; state.speed = speedOption(modelOptions(state.model, state.effort, state.speed))?.currentValue || STANDARD_SPEED; }
      else if (params.configId === 'speed') state.speed = params.value;
      else state.effort = params.value;
      return { configOptions: modelOptions(state.model, state.effort, state.speed) };
    }
    if (method === 'session/context') { return { usage: states.get(id)?.usage, context: publishContext(id) }; }
    if (method === 'account/usage') return { success: true, data: { provider: 'codex', ...(await wire.request('account/rateLimits/read')) } };
    if (method === '_session/steer') {
      const task = turns.get(id); if (!task?.turnId || task.compact || task.cancelled) return { queued: false, retryable: !task?.turnId && !task?.compact && !task?.cancelled, dropped: '当前没有可插话的运行任务' };
      await wire.request('turn/steer', { threadId: physical(id), expectedTurnId: task.turnId, input: params.prompt ? codexInput(params.prompt) : input(params.message) });
      update(id, { sessionUpdate: 'user_message_chunk', ...(params.foxMainBot ? { _meta: { foxMainBot: true } } : {}), content: textContent(params.message) }); return { queued: true };
    }
    if (method === 'session/cancel') {
      const task = turns.get(id); if (!task) return {};
      task.cancelled = true;
      task.abort.abort();
      await interrupt(id, task);
      return {};
    }
    if (method === 'session/prompt' || method === 'session/compact') {
      if (turns.has(id)) throw new Error('会话已有运行任务');
      let resolve, reject;
      const completion = new Promise((a,b) => { resolve=a; reject=b; });
      // Attach a handler before awaiting the RPC to avoid an unhandled early failure.
      completion.catch(() => {});
      const task = { resolve, reject, startedAt: Date.now(), abort: new AbortController(), compact: method === 'session/compact' }; turns.set(id, task);
      try {
        const r = await wire.request(task.compact ? 'thread/compact/start' : 'turn/start', task.compact ? { threadId: physical(id) } : { threadId: physical(id), ...(params.foxLiveDirectory && !states.get(id)?.trusted ? { sandboxPolicy: { type: 'workspaceWrite', writableRoots: [states.get(id)?.cwd, params.foxLiveDirectory].filter(Boolean), networkAccess: false } } : {}), input: codexInput(params.prompt), model: states.get(id)?.model, serviceTier: serviceTier(states.get(id)?.model, states.get(id)?.speed), effort: modelOptions(states.get(id)?.model, states.get(id)?.effort).find(o => o.id === 'reasoning_effort')?.currentValue });
        if (turns.get(id) === task) {
          task.turnId ||= r.turn?.id;
          if (task.cancelled) await interrupt(id, task);
        }
        const result = await completion;
        return task.compact ? { compacted: result.status === 'completed' && task.compactionSeen === true, stopReason: result.stopReason } : result;
      } catch (error) { if (turns.get(id) === task && !task.unconfirmed && !(error instanceof UnconfirmedResultError)) turns.delete(id); throw error; }
    }
    throw new Error(`Codex 不支持操作 ${method}`);
  };
  return adapter;
}
