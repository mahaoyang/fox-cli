import { sessionTrustAllTools } from '../../../shared/policies/settings.js';

export function createCodexStarter({ readCliLogs, createCcrModelDiscovery, createCodexAdapter, resolveSystemBinary, runtimes, spawn, acpProcesses, conversations, diagnostics, assertProxy, stopChild, handleAcpLine, publish, rememberModelCatalog, startProviderTask, callExpert, attach, ready, publishPermission }) {
  async function launchCodex(item, env, { overrides = [], redact = text => text, discoverGatewayModels, publishCatalog = true } = {}) {
    const binary = item.systemMode ? resolveSystemBinary('codex', item.codexPath) : await runtimes.resolve('codex', item.codexPath);
    assertProxy(item, env);
    const child = spawn(binary, ['app-server', '--listen', 'stdio://', ...(item.systemMode ? [] : ['-c', 'cli_auth_credentials_store="file"']), ...overrides.flatMap(value => ['-c', value])], { cwd: item.cwd, env, stdio: ['pipe','pipe','pipe'] });
    readCliLogs(child.stderr, raw => { const text = redact(raw); diagnostics.set(item.id, text.slice(-4000)); publish(item.id, 'log', { text }); });
    return createCodexAdapter(child, {
      cwd: item.cwd,
      callExpert: callExpert && ((sid, input, signal) => callExpert(item.id, sid, input, signal)),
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
    attach(item, adapter, 'Codex 已断开');
    try {
      const init = await adapter.call('initialize');
      checkAborted();
      return ready(item, init);
    } catch (error) { stopChild(acpProcesses, item.id); throw error; }
  }

  return { launchCodex, startCodex };
}
