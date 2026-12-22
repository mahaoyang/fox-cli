import { createAcpStarter } from './start-acp.mjs';
import { createCcrStarter } from './start-ccr.mjs';
import { createClaudeStarter } from './start-claude.mjs';
import { createCodexStarter } from './start-codex.mjs';
import { createDeepseekStarter } from './start-deepseek.mjs';
import { createKiroSupport } from './kiro.mjs';
import { createSessionRecovery } from './session-recovery.mjs';
import path from 'node:path';

// Starts the client an account uses and owns the connection attempt: one at a time, cancellable, never direct when a proxy is set.
export function createProviderRuntime(input) {
  const deps = { checkpointProviderEvents: () => {}, logRuntime: () => {}, ...input };
  const {
    checkWorkspace, createSimulation, restorePendingKiroCredentials, systemAgentEnv, resolveSystemBinary,
    antigravityEnv, deleteAntigravityConversation, readAntigravityUsage, resolveAntigravity, ensureProfile,
    runtimes, importingProfiles, acpProcesses, proxyProcesses, loginProcesses, sessions, conversations,
    initializations, diagnostics, kiroModels, kiroModelRefreshes, applyProxy, assertProxy, stopChild,
    markDisconnected, handleAcpLine, permissionRequests, providerSessions, publish, rejectPending,
    requireSessionCapability,
  } = deps;

  // Binds an adapter to its account; an unexpected exit clears the connection.
  function attach(item, adapter, disconnected) {
    acpProcesses.set(item.id, adapter);
    adapter.once('exit', () => {
      if (acpProcesses.get(item.id) !== adapter) return;
      rejectPending(item.id, new Error(disconnected));
      acpProcesses.delete(item.id);
      markDisconnected(item.id);
      publish(item.id, 'status', { status: 'stopped' });
    });
  }
  function ready(item, init, catalog) {
    initializations.set(item.id, init);
    if (catalog) publish(item.id, 'model-options', catalog);
    publish(item.id, 'initialized', init);
    publish(item.id, 'status', { status: 'running', init });
    return { init };
  }
  function publishPermission(item, packet) {
    permissionRequests.set(`${item.id}:${packet.id}`, { instanceId: item.id, requestId: packet.id, sessionId: packet.params.sessionId });
    publish(item.id, 'permission', packet);
  }

  const context = { ...deps, attach, ready, publishPermission };
  const { initializeKiroCredentials, prepareKiro, refreshKiroModels } = createKiroSupport(context);
  const { launchCodex, startCodex } = createCodexStarter(context);
  const startClaude = createClaudeStarter(context);
  const startCcr = createCcrStarter({ ...context, launchCodex });
  const startDeepseek = createDeepseekStarter(context);
  const startAcpProcess = createAcpStarter({ ...context, refreshKiroModels });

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
    if (item.provider === 'deepseek') return startDeepseek(item, env, { checkAborted });
    if (item.provider === 'codex') return startCodex(item, env, { checkAborted });
    return startAcpProcess(item, env, { agy, checkAborted });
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

  const { reconnectSession } = createSessionRecovery({ checkWorkspace, acpProcesses, requireSessionCapability, providerSessions });

  return { prepareKiro, startAcp, abortStart, refreshKiroModels, queryAntigravityUsage, deleteAntigravitySession, reconnectSession, starts };
}
