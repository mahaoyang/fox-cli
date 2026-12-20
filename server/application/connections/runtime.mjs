import { agentFeatureMethod } from '../../../shared/policies/agent-features.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { mergeKiroModelCatalog, kiroModelOptions } from '../../../shared/policies/kiro-model-options.js';
import { latestContext } from '../../../shared/policies/context-usage/index.js';
import { createSessionRecovery } from './session-recovery.mjs';
import appInfo from '../../../shared/app-info.cjs';
import path from 'node:path';

export function createProviderRuntime({ checkWorkspace, createCcrClientAdapter, createCcrLaunchConfig, getCcrUsage, cachedCcrModels, claudeEnv, claudeSystemEnv, resolveClaude, createClaudeAdapter, createDeepseekAdapter, ccrOrigin, deepseekCredentials, discoverKiroModelTemplate, createSessionProcesses, readCliLogs, createCcrModelDiscovery, createCodexAdapter, createSimulation, restorePendingKiroCredentials, initializeAgentDirectories, executableSearchPath, realUserHome, systemAgentEnv, resolveSystemBinary, antigravityAcpArgs, antigravityEnv, configureAntigravitySessions, backgroundGuidance, deleteAntigravityConversation, readAntigravityUsage, resolveAntigravity, ensureProfile, runtimes, spawn, importingProfiles, acpProcesses, proxyProcesses, loginProcesses, sessions, conversations, initializations, diagnostics, kiroModels, kiroModelRefreshes, applyProxy, assertProxy, stopChild, markDisconnected, handleAcpLine, permissionRequests, compactWaiters, rpc, providerSessions, publish, rejectPending, rememberModelCatalog, requireSessionCapability, acquireProviderBackground, trackProviderTurn, checkpointProviderEvents = () => {}, logRuntime = () => {}, openClaudeTaskLaunch, startProviderTask, openProviderMcp }) {
async function initializeKiroCredentials(item, home) {
  const env = initializeAgentDirectories(home, ensureProfile(item.id));
  await prepareKiro(item, env, true);
}
async function prepareKiro(item, env, initialize = false, { signal } = {}) {
  if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
  const binary = item.systemMode ? resolveSystemBinary('kiro-cli', item.kiroPath) : await runtimes.resolve('kiro-cli', item.kiroPath);
  if (signal?.aborted) throw new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开');
  env.PATH = executableSearchPath(binary);
  if (!initialize && item.kiroPath && item.kiroPath !== 'kiro-cli') return;
  await new Promise((resolve, reject) => {
    const child = spawn(binary, ['settings', 'app.disableAutoupdates', 'true'], { env, stdio: 'ignore' });
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      error ? reject(error) : resolve();
    };
    const onAbort = () => { child.kill('SIGKILL'); finish(new Error(typeof signal.reason === 'string' ? signal.reason : '已手动断开')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(new Error('关闭 Kiro 自动更新超时')); }, 15000);
    child.on('error', e => finish(e));
    child.on('exit', code => finish(code === 0 ? null : new Error('无法关闭 Kiro 自动更新')));
  });
}
const starts = new Map();
const startAborts = new Map();
const startEpoch = new Map();
function abortStart(id, reason = '已手动断开') {
  startEpoch.set(id, (startEpoch.get(id) || 0) + 1);
  startAborts.get(id)?.abort(reason);
}
async function startAcp(item) {
  if (importingProfiles.has(item.id)) throw new Error('配置正在导入，请稍后连接');
  if (starts.has(item.id)) return starts.get(item.id);
  const epoch = startEpoch.get(item.id) || 0;
  const controller = new AbortController();
  const checkAborted = () => {
    if (controller.signal.aborted || (startEpoch.get(item.id) || 0) !== epoch) {
      throw new Error(typeof controller.signal.reason === 'string' ? controller.signal.reason : '已手动断开');
    }
  };
  startAborts.set(item.id, controller);
  const task = startAcpOnce(item, { signal: controller.signal, checkAborted });
  starts.set(item.id, task);
  try { return await task; } finally {
    if (starts.get(item.id) === task) starts.delete(item.id);
    if (startAborts.get(item.id) === controller) startAborts.delete(item.id);
  }
}
async function startAcpOnce(item, { signal, checkAborted = () => {} } = {}) {
  checkAborted();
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
    try {
      const init = await child.call('initialize', {});
      checkAborted();
      initializations.set(item.id, init);
      publish(item.id, 'status', { status: 'running', init });
      return { init };
    } catch (error) { stopChild(acpProcesses, item.id); throw error; }
  }
  const antigravity = item.provider === 'antigravity';
  const profileEnv = ensureProfile(item.id);
  const env = item.systemMode
    ? systemAgentEnv()
    : (antigravity ? antigravityEnv(path.dirname(profileEnv.CODEX_HOME), profileEnv) : profileEnv);
  const agy = antigravity ? (item.systemMode ? resolveSystemBinary('agy') : await resolveAntigravity(runtimes)) : null;
  checkAborted();
  diagnostics.delete(item.id);
  kiroModels.delete(item.id);
  kiroModelRefreshes.delete(item.id);
  await applyProxy(item, env, { signal });
  checkAborted();
  if ((item.provider === 'kiro' || !item.provider) && !item.systemMode) {
    await prepareKiro(item, env, false, { signal });
    checkAborted();
    await restorePendingKiroCredentials(path.dirname(env.CODEX_HOME), stage => initializeKiroCredentials(item, stage));
    checkAborted();
  }
  if (item.provider === 'claude') return startClaude(item, env, { checkAborted, home: path.dirname(profileEnv.CODEX_HOME) });
  if (item.provider === 'ccr') return startCcr(item, env, { signal, checkAborted });
  if (item.provider === 'deepseek') return startHttpProvider(item, env, { checkAborted });
  if (item.provider === 'codex') return startCodex(item, env, { checkAborted });
  const binary = agy || (item.systemMode ? resolveSystemBinary('kiro-cli', item.kiroPath) : await runtimes.resolve('kiro-cli', item.kiroPath));
  checkAborted();
  let args = antigravity ? ['acp'] : ['acp', '--agent-engine=v3'];
  if (antigravity && openProviderMcp) args = await antigravityAcpArgs(binary, { cwd: item.cwd, env, mcp: true });
  checkAborted();
  const agyMcp = antigravity && args.includes('--process-per-session');

  assertProxy(item, env);
  const clientInfo = { name: 'Fox CLI Manager', version: appInfo.version };
  const initialize = { protocolVersion: 2, info: clientInfo, capabilities: {}, clientInfo, clientCapabilities: { session: { compaction: {} }, ...(antigravity ? {} : { _meta: { kiro: { openExternalUrl: true } } }) } };
  const p = createSessionProcesses({
    spawn: () => { assertProxy(item, env); return spawn(binary, args, { cwd: item.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); },
    initialize,
    sessionSystemPrompt: backgroundGuidance,
    preferResume: antigravity,
    prepareSession: agyMcp && openProviderMcp ? async (params, capabilities) => {
      if (!capabilities.agentCapabilities?.mcpCapabilities?.http ||
          !params._meta?.kiro?.policyPreset?.includes('allow-all')) return;
      let sid = params.sessionId;
      const launch = await openProviderMcp(item.id, () => sid);
      if (!launch) return;
      return {
        params: { ...params, mcpServers: [...(params.mcpServers || []), launch.server] },
        attach: sessionId => { sid = sessionId; },
        dispose: launch.dispose,
      };
    } : undefined,
    acquireBackground: () => acquireProviderBackground?.(item.id),
    dismissPermission: requestId => {
      if (permissionRequests.delete(`${item.id}:${requestId}`)) publish(item.id, 'permission-dismissed', { requestId });
    },
    onAutomaticTurn: (sid, promise, isRunning) => trackProviderTurn?.(item.id, sid, promise, isRunning),
    dispatch: packet => {
      handleAcpLine(item.id, JSON.stringify(packet));
      if (packet.params?.update?._meta?.fox?.backgroundLifecycle) checkpointProviderEvents();
    },
    retired: sid => {
      const entry = conversations.get(item.id)?.get(sid); if (entry) entry.disconnected = true;
      for (const [key, request] of permissionRequests) if (request.instanceId === item.id && request.sessionId === sid) permissionRequests.delete(key);
      compactWaiters.get(`${item.id}:${sid}`)?.({ status: 'unconfirmed', error: '会话进程已断开' });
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
  p.modelEnvironment = env; p.spawnfile = binary;
  acpProcesses.set(item.id, p);
  try {
    const init = await rpc(item.id, 'initialize', initialize);
    checkAborted();
    const compact = antigravity && agentFeatureMethod(init, 'compact', item.provider);
    if (antigravity) configureAntigravitySessions(p, {
      home: env.HOME, compact,
      context: sessionId => latestContext(conversations.get(item.id)?.get(sessionId)?.events, { provider: item.provider }),
      emit: packet => handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet })),
    });
    if (antigravity && !compact) {
      const caps = init.agentCapabilities ||= {};
      const meta = caps._meta ||= {};
      const fox = meta.fox ||= {};
      const methods = Array.isArray(fox.extensionMethods) ? fox.extensionMethods : [];
      fox.extensionMethods = [...methods, 'session/compact'];
    }
    initializations.set(item.id, init);
    publish(item.id, 'initialized', init);
    publish(item.id, 'status', { status: 'running', init });
    if (!antigravity) {
      const refresh = refreshKiroModels(item, env, p);
      kiroModelRefreshes.set(item.id, refresh);
      void refresh.finally(() => { if (kiroModelRefreshes.get(item.id) === refresh) kiroModelRefreshes.delete(item.id); });
    }
    return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}
async function queryAntigravityUsage(item) {
  const acp = acpProcesses.get(item.id);
  if (!acp?.modelEnvironment) throw new Error('请先连接 Antigravity');
  assertProxy(item, acp.modelEnvironment);
  return readAntigravityUsage(acp.spawnfile, { cwd: item.cwd, env: acp.modelEnvironment });
}
async function deleteAntigravitySession(item, sessionId) {
  const profileEnv = ensureProfile(item.id);
  const env = item.systemMode ? systemAgentEnv() : antigravityEnv(path.dirname(profileEnv.CODEX_HOME), profileEnv);
  const binary = acpProcesses.get(item.id)?.spawnfile || (item.systemMode ? resolveSystemBinary('agy') : await resolveAntigravity(runtimes));
  return deleteAntigravityConversation(binary, sessionId, { env });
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
    const binary = item.systemMode ? resolveSystemBinary('kiro-cli', item.kiroPath) : await runtimes.resolve('kiro-cli', item.kiroPath);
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
async function startHttpProvider(item, env, { checkAborted = () => {} } = {}) {
  checkAborted();
  assertProxy(item, env);
  const home = path.dirname(env.CODEX_HOME);
  const { apiKey } = deepseekCredentials(home, item.provider);
  const proxy = item.proxyUri ? env.HTTPS_PROXY || env.https_proxy : undefined;
  const adapter = createDeepseekAdapter({
    apiKey, proxy,
    directory: path.join(home, '.deepseek', 'sessions'),
    emit: packet => handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet })),
    startBackgroundTask: startProviderTask && ((sid, declaration, signal) => startProviderTask(item.id, sid, declaration, signal)),
    trustSession: sid => sessionTrustAllTools(conversations.get(item.id)?.get(sid)),
    permission: packet => publishPermission(item, packet),
  });
  acpProcesses.set(item.id, adapter);
  adapter.once('exit', () => {
    if (acpProcesses.get(item.id) !== adapter) return;
    rejectPending(item.id, new Error('API 连接已断开'));
    acpProcesses.delete(item.id); markDisconnected(item.id);
    publish(item.id, 'status', { status: 'stopped' });
  });
  try {
    const init = await adapter.call('initialize');
    const catalog = await adapter.call('fox/modelOptions', item.settings);
    checkAborted();
    initializations.set(item.id, init);
    rememberModelCatalog('deepseek', catalog);
    publish(item.id, 'model-options', catalog); publish(item.id, 'initialized', init);
    publish(item.id, 'status', { status: 'running', init }); return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}
function publishPermission(item, packet) {
  permissionRequests.set(`${item.id}:${packet.id}`, { instanceId: item.id, requestId: packet.id, sessionId: packet.params.sessionId });
  publish(item.id, 'permission', packet);
}
async function startClaude(item, env, { checkAborted = () => {}, home: profileHome } = {}) {
  checkAborted();
  const home = profileHome || path.dirname(env.CODEX_HOME);
  const isolated = item.systemMode ? claudeSystemEnv(env) : claudeEnv(home, env);
  const binary = item.systemMode ? resolveSystemBinary('claude') : await resolveClaude(runtimes);
  checkAborted();
  assertProxy(item, isolated);
  const adapter = createClaudeAdapter({
    directory: path.join(home, 'claude-sessions'),
    configDirectory: item.systemMode ? (isolated.CLAUDE_CONFIG_DIR || path.join(realUserHome(), '.claude')) : isolated.CLAUDE_CONFIG_DIR,
    openTaskLaunch: openClaudeTaskLaunch && (sessionId => openClaudeTaskLaunch(item.id, sessionId)),
    defaultModel: () => item.settings.model,
    usageCacheFile: item.systemMode && !isolated.CLAUDE_CONFIG_DIR
      ? path.join(realUserHome(), '.claude.json')
      : path.join(isolated.CLAUDE_CONFIG_DIR, '.claude.json'),
    controlCwd: home,
    log: event => logRuntime({ ...event, instanceId: item.id }),
    onUsage: usage => publish(item.id, 'account-usage', usage),
    acquireBackground: () => acquireProviderBackground?.(item.id) || (() => {}),
    onAutomaticTurn: (sessionId, promise, isRunning) => trackProviderTurn?.(item.id, sessionId, promise, isRunning),
    emit: packet => {
      handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet }));
      const meta = packet.update?._meta?.fox;
      if (meta?.kind !== 'output_progress' && !meta?.live) checkpointProviderEvents();
    },
    redact: text => text,
    resolve: () => binary,
    spawn(binary, args, cwd, extraEnv) {
      assertProxy(item, isolated);
      checkWorkspace?.(cwd);
      return spawn(binary, args, { cwd, env: { ...isolated, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    },
  });
  adapter.spawnfile = binary;
  acpProcesses.set(item.id, adapter);
  adapter.once('exit', () => {
    if (acpProcesses.get(item.id) !== adapter) return;
    rejectPending(item.id, new Error('Claude Code 已断开'));
    acpProcesses.delete(item.id);
    markDisconnected(item.id);
    publish(item.id, 'status', { status: 'stopped' });
  });
  try {
    const init = await adapter.call('initialize');
    checkAborted();
    initializations.set(item.id, init);
    publish(item.id, 'initialized', init);
    publish(item.id, 'status', { status: 'running', init });
    const requested = { model: item.settings.model, reasoningEffort: item.settings.reasoningEffort };
    void adapter.call('fox/modelOptions', requested).then(catalog => {
      if (acpProcesses.get(item.id) !== adapter) return;
      rememberModelCatalog('claude', catalog);
      if (item.settings.model === requested.model && item.settings.reasoningEffort === requested.reasoningEffort) {
        publish(item.id, 'model-options', catalog);
      }
    }).catch(error => {
      if (acpProcesses.get(item.id) === adapter) logRuntime({ source: 'claude', profileId: item.id, event: 'catalog-error', error: error.message });
    });
    return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}
async function startCcr(item, env, { signal, checkAborted = () => {} } = {}) {
  checkAborted();
  assertProxy(item, env);
  const home = path.dirname(env.CODEX_HOME);
  const baseUrl = ccrOrigin(item.ccrUrl);
  const { apiKey } = deepseekCredentials(home, 'ccr');
  const proxy = item.proxyUri ? env.HTTPS_PROXY : undefined;
  const { models, clients, catalogErrors } = await cachedCcrModels(home, { apiKey, baseUrl, proxy, signal });
  checkAborted();
  assertProxy(item, env);
  for (const message of catalogErrors) publish(item.id, 'log', { text: message });
  const update = packet => {
    handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet }));
    if (packet.update?._meta?.fox?.backgroundLifecycle) checkpointProviderEvents();
  };
  const redact = value => String(value).replaceAll(apiKey, '[CCR API Key]');
  const { claudeEnv, claudeDirectory, codexEnv, overrides } = createCcrLaunchConfig({ env, home, baseUrl, apiKey });
  const claude = createClaudeAdapter({
    directory: claudeDirectory, configDirectory: claudeEnv.CLAUDE_CONFIG_DIR, emit: update, redact,
    nativeBackground: true,
    openTaskLaunch: openClaudeTaskLaunch && (sessionId => openClaudeTaskLaunch(item.id, sessionId)),
    acquireBackground: () => acquireProviderBackground?.(item.id) || (() => {}),
    onAutomaticTurn: (sessionId, promise, isRunning) => trackProviderTurn?.(item.id, sessionId, promise, isRunning),
    resolve: () => runtimes.resolve('claude'),
    spawn(binary, args, cwd, extraEnv) {
      claude.spawnfile = binary;
      assertProxy(item, env);
      checkWorkspace?.(cwd);
      return spawn(binary, args, { cwd, env: { ...claudeEnv, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
    },
  });
  const adapter = createCcrClientAdapter({
    models, clients, defaultModel: item.settings.model, claude, emit: update,
    getUsage: () => getCcrUsage({ apiKey, baseUrl, proxy }),
    async startCodex() {
      const client = await launchCodex(item, codexEnv, {
        overrides, redact, discoverGatewayModels: async () => models.filter(model => clients[model] === 'codex'), publishCatalog: false,
      });
      try {
        await client.call('initialize');
        await client.call('fox/modelOptions');
        return client;
      } catch (error) { client.kill(); throw new Error(redact(error.message)); }
    },
  });
  acpProcesses.set(item.id, adapter);
  adapter.once('exit', () => {
    if (acpProcesses.get(item.id) !== adapter) return;
    rejectPending(item.id, new Error('CCR 已断开'));
    acpProcesses.delete(item.id); markDisconnected(item.id);
    publish(item.id, 'status', { status: 'stopped' });
  });
  try {
    const init = await adapter.call('initialize');
    const catalog = await adapter.call('fox/modelOptions');
    checkAborted();
    initializations.set(item.id, init);
    publish(item.id, 'model-options', catalog);
    publish(item.id, 'initialized', init);
    publish(item.id, 'status', { status: 'running', init });
    return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}
async function launchCodex(item, env, { overrides = [], redact = text => text, discoverGatewayModels, publishCatalog = true } = {}) {
  const binary = item.systemMode ? resolveSystemBinary('codex', item.codexPath) : await runtimes.resolve('codex', item.codexPath);
  assertProxy(item, env);
  const child = spawn(binary, ['app-server', '--listen', 'stdio://', ...(item.systemMode ? [] : ['-c', 'cli_auth_credentials_store="file"']), ...overrides.flatMap(value => ['-c', value])], { cwd: item.cwd, env, stdio: ['pipe','pipe','pipe'] });
  readCliLogs(child.stderr, raw => { const text = redact(raw); diagnostics.set(item.id, text.slice(-4000)); publish(item.id, 'log', { text }); });
  return createCodexAdapter(child, {
    cwd: item.cwd,
    startBackgroundTask: startProviderTask && ((sid, args, signal) => startProviderTask(item.id, sid, args, signal)),
    discoverGatewayModels: discoverGatewayModels || createCcrModelDiscovery(env, { getProxy: () => {
      assertProxy(item, env);
      return item.proxyUri ? env.HTTPS_PROXY : undefined;
    } }),
    emit: packet => {
      if (!publishCatalog && packet.update.sessionUpdate === 'config_option_update') return;
      handleAcpLine(item.id, JSON.stringify({ method: 'session/update', params: packet }));
    },
    initialSessions: [...(conversations.get(item.id)?.values() || [])].map(entry => entry.session),
    trustSession: sid => sessionTrustAllTools(conversations.get(item.id)?.get(sid)),
    permission: packet => publishPermission(item, packet),
    notification: (method, params) => {
      if (!publishCatalog) return;
      if (method === 'account/rateLimits/updated') publish(item.id, 'account-usage', { ...params, provider: 'codex' });
      if (method !== 'fox/modelOptions') return;
      const { gatewayCatalog, configOptions } = params;
      if (!gatewayCatalog) rememberModelCatalog('codex', { configOptions });
      const option = configOptions?.find(o => o.id === 'model');
      if (option?.options?.some(o => o.value === item.settings.model)) option.currentValue = item.settings.model;
      publish(item.id, 'model-options', { configOptions });
    },
    log: text => publish(item.id, 'log', { text: redact(text) }),
  });
}
async function startCodex(item, env, { checkAborted = () => {} } = {}) {
  checkAborted();
  const adapter = await launchCodex(item, env);
  try { checkAborted(); } catch (error) { adapter.kill('SIGKILL'); throw error; }
  acpProcesses.set(item.id, adapter);
  adapter.once('exit', () => {
    if (acpProcesses.get(item.id) !== adapter) return;
    rejectPending(item.id, new Error('Codex 已断开')); acpProcesses.delete(item.id); markDisconnected(item.id);
    publish(item.id, 'status', { status: 'stopped' });
  });
  try {
    const init = await adapter.call('initialize');
    checkAborted();
    initializations.set(item.id, init);
    publish(item.id, 'initialized', init); publish(item.id, 'status', { status: 'running', init }); return { init };
  } catch (error) { stopChild(acpProcesses, item.id); throw error; }
}

const { reconnectSession } = createSessionRecovery({ checkWorkspace, acpProcesses, requireSessionCapability, providerSessions });

return { initializeKiroCredentials, prepareKiro, startAcp, abortStart, refreshKiroModels, queryAntigravityUsage, deleteAntigravitySession, reconnectSession, starts };
}
