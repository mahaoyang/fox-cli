import path from 'node:path';
import appInfo from '../../../shared/app-info.cjs';
import { agentFeatureMethod } from '../../../shared/policies/agent-features.js';
import { latestContext } from '../../../shared/policies/context-usage/index.js';

// Kiro and Antigravity speak ACP; their session processes share one transport.
export function createAcpStarter({ createSessionProcesses, readCliLogs, resolveSystemBinary, antigravityAcpArgs, configureAntigravitySessions, backgroundGuidance, runtimes, spawn, acpProcesses, conversations, diagnostics, kiroModelRefreshes, assertProxy, stopChild, handleAcpLine, permissionRequests, compactWaiters, rpc, publish, acquireProviderBackground, trackProviderTurn, checkpointProviderEvents, logRuntime, openProviderMcp, ready, refreshKiroModels }) {
  async function startAcpProcess(item, env, { agy, checkAborted }) {
    const antigravity = item.provider === 'antigravity';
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
      isolateSessions: agyMcp,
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
      const result = ready(item, init);
      if (!antigravity) {
        const refresh = refreshKiroModels(item, env, p);
        kiroModelRefreshes.set(item.id, refresh);
        void refresh.finally(() => { if (kiroModelRefreshes.get(item.id) === refresh) kiroModelRefreshes.delete(item.id); });
      }
      return result;
    } catch (error) { stopChild(acpProcesses, item.id); throw error; }
  }

  return startAcpProcess;
}
