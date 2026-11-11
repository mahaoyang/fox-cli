import { factoryUsage } from '../../infrastructure/providers/factory-usage.mjs';
import { createFactoryAdapter } from '../../infrastructure/providers/factory.mjs';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { createDeepseekAdapter } from '../../infrastructure/providers/deepseek.mjs';
import { deepseekCredentials } from '../../infrastructure/providers/deepseek-credentials.mjs';
import { mergeKiroModelCatalog, kiroModelOptions } from '../../../shared/policies/kiro-model-options.js';
import { discoverKiroModelTemplate } from '../../infrastructure/providers/kiro-model-template.mjs';
import { createSessionRecovery } from './session-recovery.mjs';
import { createSessionProcesses } from '../../infrastructure/processes/sessions.mjs';
import appInfo from '../../../shared/app-info.cjs';
import { readCliLogs } from '../../infrastructure/logging/cli.mjs';
import { createCodexAdapter } from '../../infrastructure/providers/codex.mjs';
import { createSimulation } from '../../infrastructure/providers/simulation.mjs';
import { restorePendingKiroCredentials } from '../../infrastructure/providers/kiro-credentials.mjs';
import { agentEnv, agentDirectories } from '../../infrastructure/processes/agent-env.mjs';
import { factoryCredentials } from '../../infrastructure/providers/factory-credentials.mjs';
import fs from 'node:fs';
import path from 'node:path';

export function createProviderRuntime({ ensureProfile, runtimes, spawn, importingProfiles, acpProcesses, proxyProcesses, loginProcesses, sessions, conversations, initializations, diagnostics, kiroModels, kiroModelRefreshes, applyProxy, assertProxy, stopChild, markDisconnected, handleAcpLine, permissionRequests, compactWaiters, rpc, publish, rejectPending, rememberModelCatalog, requireSessionCapability, logRuntime = () => {} }) {
async function initializeKiroCredentials(item, home) {
  const env = agentEnv(home, ensureProfile(item.id));
  for (const dir of agentDirectories(env)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  await prepareKiro(item, env, true);
}
async function prepareKiro(item, env, initialize = false) {
  const binary = await runtimes.resolve('kiro-cli', item.kiroPath);
  env.PATH = path.dirname(binary) + path.delimiter + (process.env.PATH || '');
  if (!initialize && item.kiroPath && item.kiroPath !== 'kiro-cli') return;
  await new Promise((resolve, reject) => {
    const child = spawn(binary, ['settings', 'app.disableAutoupdates', 'true'], { env, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('关闭 Kiro 自动更新超时')); }, 15000);
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error('无法关闭 Kiro 自动更新')); });
  });
}
const starts = new Map();
async function startAcp(item) {
  if (importingProfiles.has(item.id)) throw new Error('配置正在导入，请稍后连接');
  if (starts.has(item.id)) return starts.get(item.id);
  const task = startAcpOnce(item); starts.set(item.id, task);
  try { return await task; } finally { starts.delete(item.id); }
}
async function startAcpOnce(item) {
  if (item.proxyUri && !item.simulation && (item.proxyEnabled === false || (acpProcesses.has(item.id) && !proxyProcesses.has(item.id)))) {
    stopChild(acpProcesses, item.id); stopChild(loginProcesses, item.id); markDisconnected(item.id);
    throw new Error('代理已暂停或中断，此配置禁止直连，请启用代理后重连');
  }
  if (acpProcesses.has(item.id)) return { sessionId: sessions.get(item.id) };
  if (item.simulation) {
    const child = createSimulation(packet => handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet })), [...(conversations.get(item.id)?.values() || [])].map(entry => entry.session));
    if (item.provider === 'codex') {
      const call = child.call;
      child.call = async (method, params) => {
        const result = await call(({ 'session/compact': '_kiro/session/compact', 'session/context': '_kiro/session/context', 'account/usage': '_kiro/account/getUsage' })[method] || method, params);
        if (method === 'initialize') { result.agentInfo.name = 'Codex · 测试模式'; result.agentCapabilities._meta.fox = { extensionMethods: ['session/compact','session/context','_session/steer'] }; }
        return result;
      };
    }
    acpProcesses.set(item.id, child);
    child.on('exit', () => { if (acpProcesses.get(item.id) === child) { acpProcesses.delete(item.id); markDisconnected(item.id); } });
    const init = await child.call('initialize', {});
    initializations.set(item.id, init);
    publish(item.id, 'status', { status: 'running', init });
    return { init };
  }
  const env = ensureProfile(item.id);
  diagnostics.delete(item.id);
  kiroModels.delete(item.id);
  kiroModelRefreshes.delete(item.id);
  await applyProxy(item, env);
  if (item.provider === 'kiro' || !item.provider) {
    await prepareKiro(item, env);
    await restorePendingKiroCredentials(path.dirname(env.CODEX_HOME), stage => initializeKiroCredentials(item, stage));
  }
  if (item.provider === 'deepseek') return startDeepseek(item, env);
  if (item.provider === 'codex') return startCodex(item, env);
  const factory = item.provider === 'factory';
  const binary = factory ? await runtimes.resolve('droid') : await runtimes.resolve('kiro-cli', item.kiroPath);
  if (factory) {
    const key = factoryCredentials(path.dirname(env.CODEX_HOME)).apiKey;
    if (key) env.FACTORY_API_KEY = key;
    else delete env.FACTORY_API_KEY;
    env.HOME = path.dirname(env.CODEX_HOME);
    env.USERPROFILE = env.HOME;
  }
  assertProxy(item, env);
  const initialize = { protocolVersion: 1, clientInfo: { name: 'Fox CLI Manager', version: appInfo.version }, clientCapabilities: { session: { compaction: {} }, _meta: { kiro: { openExternalUrl: true } } } };
  if (factory) initialize.clientCapabilities = {};
  const p = createSessionProcesses({
    spawn: () => { assertProxy(item, env); return spawn(binary, factory ? ['exec', '--output-format', 'acp'] : ['acp', '--agent-engine=v3'], { cwd: item.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); },
    initialize,
    dispatch: packet => handleAcpLine(item.id, JSON.stringify(packet)),
    retired: sid => {
      const entry = conversations.get(item.id)?.get(sid); if (entry) entry.disconnected = true;
      for (const [key, request] of permissionRequests) if (request.instanceId === item.id && request.sessionId === sid) permissionRequests.delete(key);
      compactWaiters.get(`${item.id}:${sid}`)?.({ status: 'failed', error: '会话进程已断开' });
    },
    diagnose: details => logRuntime({ source: 'acp', profileId: item.id, provider: item.provider, ...details }),
    log: child => {
      logRuntime({ source: 'acp', profileId: item.id, provider: item.provider, event: 'started', pid: child.pid, executable: path.basename(binary) });
      child.once('error', error => logRuntime({ source: 'acp', profileId: item.id, provider: item.provider, event: 'process-error', error: error.message }));
      child.once('exit', (code, signal) => logRuntime({ source: 'acp', profileId: item.id, provider: item.provider, event: 'exited', code, signal }));
      readCliLogs(child.stderr, text => {
        diagnostics.set(item.id, text.slice(-4000));
        logRuntime({ source: 'acp', profileId: item.id, provider: item.provider, event: 'stderr', text });
        publish(item.id, 'log', { text });
      });
    },
  });
  if (factory) createFactoryAdapter(p, { usage: () => factoryUsage({ home: env.HOME, proxy: item.proxyUri ? env.HTTPS_PROXY || env.https_proxy : undefined, assertProxy: () => assertProxy(item, env) }) });
  p.modelEnvironment = env; p.spawnfile = binary;
  acpProcesses.set(item.id, p);
  try {
    const init = await rpc(item.id, 'initialize', initialize);
    initializations.set(item.id, init);
    publish(item.id, 'initialized', init);
    publish(item.id, 'status', { status: 'running', init });
    if (factory) return { init };
    const refresh = refreshKiroModels(item, env, p);
    kiroModelRefreshes.set(item.id, refresh);
    void refresh.finally(() => { if (kiroModelRefreshes.get(item.id) === refresh) kiroModelRefreshes.delete(item.id); });
    return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}
async function refreshKiroModels(item, env, processRef) {
  const templateReady = discoverKiroModelTemplate({
    init: initializations.get(item.id), call: (method, params) => rpc(item.id, method, params, 20000),
    isCurrent: () => acpProcesses.get(item.id) === processRef,
  }).catch(error => {
    if (acpProcesses.get(item.id) === processRef) publish(item.id, 'log', { text: `Kiro 思考强度查询失败：${error.message}` });
    return null;
  });
  try {
    const binary = await runtimes.resolve('kiro-cli', item.kiroPath);
    assertProxy(item, env);
    const result = await new Promise((resolve, reject) => {
      const child = spawn(binary, ['chat', '--list-models', '--format', 'json', '--agent-engine', 'v3'], { cwd: item.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '', error = '';
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('模型列表查询超时')); }, 20000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { error = (error + chunk).slice(-2000); });
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('close', code => { clearTimeout(timer); if (code !== 0) return reject(new Error(error || `模型列表查询失败 (${code})`)); try { resolve(JSON.parse(output)); } catch { reject(new Error('模型列表格式无效')); } });
    });
    if (acpProcesses.get(item.id) !== processRef) return;
    const options = (result.models || []).filter(m => m.model_id).map(m => ({ value: m.model_id, name: m.model_name || m.model_id, isDefault: m.model_id === result.default_model, description: m.description || '', _meta: { kiro: { rateMultiplier: m.rate_multiplier, rateUnit: m.rate_unit } } }));
    const requested = item.settings.model;
    const currentValue = options.some(o => o.value === requested) ? requested : options.some(o => o.value === result.default_model) ? result.default_model : options[0]?.value;
    let catalog = { configOptions: [{ id: 'model', name: '模型', type: 'select', currentValue, options }] };
    catalog = mergeKiroModelCatalog(catalog, await templateReady);
    if (acpProcesses.get(item.id) !== processRef) return;
    const data = kiroModelOptions(catalog, conversations.get(item.id)?.values(), requested, item.settings.reasoningEffort);
    rememberModelCatalog('kiro', data); kiroModels.set(item.id, data); publish(item.id, 'model-options', data);
  } catch (error) { if (acpProcesses.get(item.id) === processRef) publish(item.id, 'log', { text: `Kiro 模型列表查询失败：${error.message}` }); }
}
async function startDeepseek(item, env) {
  assertProxy(item, env);
  const adapter = createDeepseekAdapter({
    apiKey: deepseekCredentials(path.dirname(env.CODEX_HOME)).apiKey,
    directory: path.join(path.dirname(env.CODEX_HOME), '.deepseek', 'sessions'),
    proxy: item.proxyUri ? env.HTTPS_PROXY || env.https_proxy : undefined,
    emit: packet => handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet })),
    trustSession: sid => sessionTrustAllTools(conversations.get(item.id)?.get(sid)),
    permission: packet => { permissionRequests.set(`${item.id}:${packet.id}`, { instanceId: item.id, requestId: packet.id, sessionId: packet.params.sessionId }); publish(item.id, 'permission', packet); },
  });
  acpProcesses.set(item.id, adapter);
  adapter.once('exit', () => {
    if (acpProcesses.get(item.id) !== adapter) return;
    rejectPending(item.id, new Error('DeepSeek 已断开'));
    acpProcesses.delete(item.id); markDisconnected(item.id);
    publish(item.id, 'status', { status: 'stopped' });
  });
  const init = await adapter.call('initialize'); initializations.set(item.id, init);
  const catalog = await adapter.call('fox/modelOptions', item.settings);
  rememberModelCatalog('deepseek', catalog);
  publish(item.id, 'model-options', catalog); publish(item.id, 'initialized', init);
  publish(item.id, 'status', { status: 'running', init }); return { init };
}
async function startCodex(item, env) {
  const binary = await runtimes.resolve('codex', item.codexPath);
  assertProxy(item, env);
  const child = spawn(binary, ['app-server', '--listen', 'stdio://', '-c', 'cli_auth_credentials_store="file"'], { cwd: item.cwd, env, stdio: ['pipe','pipe','pipe'] });
  readCliLogs(child.stderr, text => { diagnostics.set(item.id, text.slice(-4000)); publish(item.id, 'log', { text }); });
  const adapter = createCodexAdapter(child, {
    emit: packet => handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet })),
    initialSessions: [...(conversations.get(item.id)?.values() || [])].map(entry => entry.session),
    trustSession: sid => sessionTrustAllTools(conversations.get(item.id)?.get(sid)),
    permission: packet => { permissionRequests.set(`${item.id}:${packet.id}`, { instanceId: item.id, requestId: packet.id, sessionId: packet.params.sessionId }); publish(item.id, 'permission', packet); },
    notification: (method, params) => { if (method === 'account/rateLimits/updated') publish(item.id, 'account-usage', { ...params, provider: 'codex' }); if (method === 'fox/modelOptions') { rememberModelCatalog('codex', params); const option = params.configOptions?.find(o => o.id === 'model'); if (option?.options?.some(o => o.value === item.settings.model)) option.currentValue = item.settings.model; publish(item.id, 'model-options', params); } },
    log: text => publish(item.id, 'log', { text }),
  });
  acpProcesses.set(item.id, adapter);
  adapter.once('exit', () => {
    if (acpProcesses.get(item.id) !== adapter) return;
    rejectPending(item.id, new Error('Codex 已断开')); acpProcesses.delete(item.id); markDisconnected(item.id);
    publish(item.id, 'status', { status: 'stopped' });
  });
  try {
    const init = await adapter.call('initialize'); initializations.set(item.id, init);
    publish(item.id, 'initialized', init); publish(item.id, 'status', { status: 'running', init }); return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}

const { reconnectSession } = createSessionRecovery({ acpProcesses, requireSessionCapability, rpc });

return { initializeKiroCredentials, prepareKiro, startAcp, refreshKiroModels, reconnectSession, starts };
}
