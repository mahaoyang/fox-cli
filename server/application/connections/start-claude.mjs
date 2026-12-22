import path from 'node:path';

export function createClaudeStarter({ checkWorkspace, claudeEnv, claudeSystemEnv, resolveClaude, createClaudeAdapter, realUserHome, resolveSystemBinary, runtimes, spawn, acpProcesses, assertProxy, stopChild, handleAcpLine, publish, rememberModelCatalog, acquireProviderBackground, trackProviderTurn, checkpointProviderEvents, logRuntime, openClaudeTaskLaunch, attach, ready }) {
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
    attach(item, adapter, 'Claude Code 已断开');
    try {
      const init = await adapter.call('initialize');
      checkAborted();
      const result = ready(item, init);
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
      return result;
    } catch (error) { stopChild(acpProcesses, item.id); throw error; }
  }

  return startClaude;
}
