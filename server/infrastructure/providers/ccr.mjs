import { ccrClientFamily } from '../../../shared/policies/providers.js';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { claudeRuntimeFlags } from './claude-runtime.mjs';
import { claudeModelOptions } from './claude-models.mjs';
import { deepseekTransport } from './deepseek-http.mjs';

export function createCcrLaunchConfig({ env, home, baseUrl, apiKey }) {
  const claudeEnv = { ...env };
  for (const key of Object.keys(claudeEnv)) {
    if (key.toUpperCase() !== 'CLAUDE_CODE_GIT_BASH_PATH' && /^(?:ANTHROPIC_|CLAUDE_CODE_|CLAUDE_CONFIG_DIR$|CLAUDECODE$)/i.test(key)) delete claudeEnv[key];
  }
  Object.assign(claudeEnv, {
    CLAUDE_CONFIG_DIR: path.join(home, '.ccr', 'claude'),
    ANTHROPIC_BASE_URL: baseUrl + '/api/anthropic',
    ANTHROPIC_AUTH_TOKEN: apiKey,
    ANTHROPIC_CUSTOM_HEADERS: 'X-CCR-Usage: raw',
    ...claudeRuntimeFlags(env),
  });
  const codexEnv = { ...env, FOX_CCR_API_KEY: apiKey };
  const overrides = [
    'model_provider="fox_ccr"',
    'model_providers.fox_ccr.name="CCR"',
    `model_providers.fox_ccr.base_url=${JSON.stringify(baseUrl + '/api/openai/v1')}`,
    'model_providers.fox_ccr.env_key="FOX_CCR_API_KEY"',
    'model_providers.fox_ccr.http_headers={ "X-CCR-Usage" = "raw" }',
    'model_providers.fox_ccr.wire_api="responses"',
  ];
  return { claudeEnv, claudeDirectory: path.join(home, '.ccr', 'claude-sessions'), codexEnv, overrides };
}

const validCcrModel = id => typeof id === 'string' && /^[a-z0-9][a-z0-9._:/-]{0,159}$/i.test(id) && id !== 'codex-auto-review';

export async function discoverCcrModels({ baseUrl, apiKey, proxy, signal }) {
  if (!apiKey) throw new Error('请先设置 CCR API Key');
  const transport = deepseekTransport({ apiKey, proxy, baseUrl, label: 'CCR', headers: { 'User-Agent': 'Fox CLI', 'anthropic-version': '2023-06-01' } });
  const requestSignal = () => signal ? AbortSignal.any([AbortSignal.timeout(20000), signal]) : AbortSignal.timeout(20000);
  async function discover(family) {
    const response = await transport.request(`/api/${family}/v1/models`, undefined, requestSignal());
    response.setEncoding('utf8');
    let body = '';
    for await (const chunk of response) {
      body += chunk;
      if (body.length > 2 * 1024 * 1024) throw new Error('CCR 模型列表过长');
    }
    const { data } = JSON.parse(body);
    if (!Array.isArray(data)) throw new Error('CCR 模型列表格式无效');
    return data.map(model => model?.id).filter(validCcrModel);
  }
  const families = ['openai', 'anthropic'];
  const results = await Promise.allSettled(families.map(discover));
  const catalogErrors = results.flatMap((result, index) => result.status === 'rejected'
    ? [`CCR ${families[index]} 模型列表查询失败：${result.reason.message}`] : []);
  const routes = new Map();
  for (const [index, result] of results.entries()) {
    if (result.status !== 'fulfilled') continue;
    const client = families[index] === 'anthropic' ? 'claude' : 'codex';
    for (const id of result.value) {
      if (!routes.has(id) || ccrClientFamily(id) === client) routes.set(id, client);
    }
  }
  const models = [...routes.keys()];
  if (!models.length) {
    transport.close();
    throw new Error(results.find(result => result.status === 'rejected')?.reason?.message || 'CCR 没有可用的 Codex 或 Claude 模型');
  }
  transport.close();
  return { models, clients: Object.fromEntries(routes), catalogErrors };
}

export async function getCcrUsage(options) {
  const transport = deepseekTransport({ ...options, label: 'CCR' });
  try {
    const response = await transport.request('/api/key/usage', undefined, AbortSignal.timeout(20000));
    response.setEncoding('utf8');
    let body = '';
    for await (const chunk of response) {
      body += chunk;
      if (body.length > 131072) throw new Error('CCR 余额响应过长');
    }
    const { currency, used_micros, remaining_micros, model_reference_prices } = JSON.parse(body);
    const valid = value => typeof value === 'string' && /^\d{1,20}$/.test(value);
    if (currency !== 'USD' || !valid(used_micros) || (remaining_micros !== null && !valid(remaining_micros))) {
      throw new Error('CCR 余额响应格式无效');
    }
    const prices = Object.fromEntries(Object.entries(model_reference_prices || {}).filter(([id, rates]) =>
      validCcrModel(id) && Array.isArray(rates) && rates.length === 3
      && rates.every(rate => rate === null || (Number.isFinite(rate) && rate >= 0))
      && rates[0] !== null && rates[1] !== null));
    return { provider: 'ccr', currency, used_micros, remaining_micros, ...(Object.keys(prices).length ? { model_reference_prices: prices } : {}) };
  } finally {
    transport.close();
  }
}

export function createCcrClientAdapter({ models, clients = {}, defaultModel, claude, startCodex, getUsage, emit }) {
  const adapter = new EventEmitter();
  const sessions = new Map();
  const clientFor = model => Object.hasOwn(clients, model) ? clients[model] : ccrClientFamily(model);
  const modelOption = model => ({
    id: 'model', name: '模型', type: 'select', currentValue: model,
    options: models.map(value => ({ value, name: value, _meta: { fox: { executionClient: clientFor(value) } } })),
  });
  let codex, startup, closed;
  function getCodex() {
    startup ||= startCodex().then(client => {
      if (closed) { client.kill(); throw new Error('CCR 已断开'); }
      codex = client;
      client.once('exit', () => adapter.kill());
      return client;
    }).catch(error => { startup = undefined; throw error; });
    return startup;
  }
  adapter.kill = signal => {
    if (closed) return;
    closed = true;
    codex?.kill(signal);
    claude.kill(signal);
    adapter.emit('exit');
  };
  adapter.activeBinaries = () => [claude.spawnfile, codex?.spawnfile].filter(Boolean);
  adapter.answerPermission = (...args) => codex?.answerPermission(...args);
  adapter.listBackgroundTasks = sessionId => sessions.get(sessionId)?.linked.get('claude')?.listBackgroundTasks(sessionId) || [];
  adapter.backgroundTask = (sessionId, params) => {
    const client = sessions.get(sessionId)?.linked.get('claude');
    if (!client) throw Object.assign(new Error('后台任务已结束'), { rpcRejected: true });
    return client.backgroundTask(sessionId, params);
  };
  adapter.settleCancelledPrompt = sessionId => Boolean(
    sessions.get(sessionId)?.client?.settleCancelledPrompt?.(sessionId)
    || claude.settleCancelledPrompt?.(sessionId)
    || codex?.settleCancelledPrompt?.(sessionId),
  );
  // Both tools are registered at Codex thread creation. Keep that thread's
  // declarations through Claude switches, including a reconnect on Claude.
  const codexTools = source => ({
    foxBackgroundTool: source.foxBackgroundTool,
    foxExpertTool: source.foxExpertTool ?? false,
  });
  const optionsFor = (model, result) => [modelOption(model), ...(result.configOptions || []).filter(option => option.id !== 'model')];
  adapter.call = async (method, params = {}) => {
    if (closed) throw new Error('CCR 已断开');
    if (method === 'account/usage') return { success: true, data: await getUsage() };
    const { sessionId } = params;
    const preferred = [params.model, defaultModel, models[0]].find(model => models.includes(model));
    if (method === 'initialize') return {
      protocolVersion: 1, agentInfo: { name: 'CCR 客户端', protocol: 'Codex App Server / Claude Code' },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { close: {}, delete: {} }, _meta: { fox: { extensionMethods: ['account/usage', 'session/context', 'session/compact', '_session/steer'] } } },
    };
    if (method === 'fox/modelOptions') {
      if (clientFor(preferred) === 'claude') return { configOptions: [modelOption(preferred), ...claudeModelOptions(preferred, params.reasoningEffort)] };
      if (!params.model) return { configOptions: [modelOption(preferred)] };
      const result = await (await getCodex()).call(method, { ...params, model: preferred });
      return { configOptions: optionsFor(preferred, result) };
    }
    if (method === 'session/new' || method === 'session/load') {
      if (params.model && !models.includes(params.model)) throw new Error('该模型已不在 CCR 可用列表中');
      const kind = clientFor(preferred);
      const nativeSessionId = params.ccrThreads?.[kind] ||
        ((!params.executionClient || params.executionClient === kind) ? params.nativeSessionId : undefined);
      if (method === 'session/load' && !nativeSessionId && !params.allowEmpty) throw new Error('当前 CCR 客户端没有可续接的原生会话');
      const client = kind === 'claude' ? claude : await getCodex();
      const result = await client.call(method, { ...params, nativeSessionId, model: preferred });
      if (closed) throw new Error('CCR 已断开');
      const ccrThreads = { ...params.ccrThreads, [kind]: result.nativeSessionId };
      const tools = codexTools(kind === 'codex' ? result : params);
      sessions.set(result.sessionId, { model: preferred, client, cwd: result.cwd || params.cwd, ccrThreads, tools, linked: new Map([[kind, client]]) });
      return { ...result, executionClient: kind, ccrThreads, ...tools, configOptions: optionsFor(preferred, result) };
    }
    const state = sessions.get(sessionId);
    if (method === 'session/delete') {
      const threads = { ...params.ccrThreads, ...state?.ccrThreads };
      if (threads.claude) await claude.call(method, { sessionId, nativeSessionId: threads.claude });
      let codexId = threads.codex;
      if (!codexId && !threads.claude && params.nativeSessionId) {
        // Older tombstones stored only the last native ID.
        const { found } = await claude.call(method, params);
        if (!found) codexId = params.nativeSessionId;
      }
      if (codexId) await (await getCodex()).call(method, { sessionId, nativeSessionId: codexId });
      sessions.delete(sessionId);
      return {};
    }
    if (!state && ['session/close', 'session/cancel'].includes(method)) return {};
    if (!state) throw new Error('CCR 会话未连接');
    if (method === 'session/close') {
      const results = await Promise.allSettled([...state.linked.values()].map(client => client.call(method, params)));
      sessions.delete(sessionId);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
      return {};
    }
    if (method === 'session/set_config_option' && params.configId === 'model') {
      if (!models.includes(params.value)) throw Object.assign(new Error('模型不在当前可用列表中'), { rpcRejected: true });
      const kind = clientFor(params.value);
      if (kind !== clientFor(state.model)) {
        const client = kind === 'claude' ? claude : await getCodex();
        const nativeSessionId = state.ccrThreads[kind];
        const linked = state.linked.has(kind);
        const result = linked
          ? await client.call(method, params)
          : await client.call(nativeSessionId ? 'session/load' : 'session/new', {
            sessionId, nativeSessionId, cwd: state.cwd, model: params.value,
            skipHistory: true, allowEmpty: true, ...state.tools, _meta: params._meta,
          });
        if (closed) throw new Error('CCR 已断开');
        if (kind === 'codex' && !linked) state.tools = codexTools(result);
        state.linked.set(kind, client);
        state.client = client;
        state.model = params.value;
        state.ccrThreads = { ...state.ccrThreads, [kind]: result.nativeSessionId || nativeSessionId };
        emit({ sessionId, update: {
          sessionUpdate: 'session_info_update', _meta: { fox: { contextUsageInvalidated: true } },
        } });
        return { configOptions: optionsFor(state.model, result), nativeSessionId: state.ccrThreads[kind], ccrThreads: state.ccrThreads, executionClient: kind, ...state.tools };
      }
    }
    const result = await state.client.call(method, params);
    if (method !== 'session/set_config_option') return result;
    if (params.configId === 'model') state.model = params.value;
    return { configOptions: optionsFor(state.model, result) };
  };
  return adapter;
}
