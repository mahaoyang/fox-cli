import path from 'node:path';

// A gateway account runs the Codex or Claude client its selected model belongs to.
export function createCcrStarter({ checkWorkspace, createCcrClientAdapter, createCcrLaunchConfig, getCcrUsage, cachedCcrModels, createClaudeAdapter, ccrOrigin, deepseekCredentials, runtimes, spawn, acpProcesses, assertProxy, stopChild, handleAcpLine, publish, acquireProviderBackground, trackProviderTurn, checkpointProviderEvents, openClaudeTaskLaunch, attach, ready, launchCodex }) {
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
    attach(item, adapter, 'CCR 已断开');
    try {
      const init = await adapter.call('initialize');
      const catalog = await adapter.call('fox/modelOptions');
      checkAborted();
      return ready(item, init, catalog);
    } catch (error) { stopChild(acpProcesses, item.id); throw error; }
  }

  return startCcr;
}
