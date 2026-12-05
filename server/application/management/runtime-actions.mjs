import { providerFor } from '../../../shared/policies/providers.js';
import { actionResult } from '../result.mjs';
import { antigravityEnv, resolveAntigravity } from '../../infrastructure/providers/antigravity.mjs';
import { claudeEnv, claudeTerminalUnset, resolveClaude } from '../../infrastructure/providers/claude-runtime.mjs';
import { agentEnv } from '../../infrastructure/processes/agent-env.mjs';
import { resolveSystemBinary } from '../../infrastructure/processes/installed-binary.mjs';

export function createRuntimeActions({ instances, instanceHome, ensureProfile, runtimes, prepareKiro, applyProxy, conversations, sessions }) {
  function resolveResume(providerId, item, data) {
    const mode = data?.resumeMode;
    const sid = data?.sessionId || sessions?.get?.(item.id);
    const entry = sid ? conversations?.get?.(item.id)?.get?.(sid) : null;
    const nativeSessionId = entry?.session?.nativeSessionId || '';
    const hasHistory = Boolean(entry && (entry.events?.length > 0 || entry.turns > 0 || entry.source === 'imported'));
    const canResume = providerId === 'kiro' ? hasHistory : Boolean(nativeSessionId && hasHistory);
    if (!mode || mode === 'new') return { args: [], resumed: false, canResume, resumeReason: '' };
    if (mode === 'resume') {
      if (providerId === 'claude') return { args: ['--resume'], resumed: true, canResume: true, resumeReason: '' };
      if (providerId === 'codex') return { args: ['resume'], resumed: true, canResume: true, resumeReason: '' };
      if (providerId === 'kiro') return { args: ['chat', '--resume-picker'], resumed: true, canResume: true, resumeReason: '' };
      if (providerId === 'antigravity' && nativeSessionId) return { args: ['--resume', nativeSessionId], resumed: true, canResume: true, resumeReason: '' };
      return {
        args: [],
        resumed: false,
        canResume: false,
        resumeReason: '当前会话无可恢复的历史记录，已自动以新对话启动',
      };
    }
    if (!canResume) {
      return {
        args: [],
        resumed: false,
        canResume: false,
        resumeReason: '',
      };
    }
    if (providerId === 'claude') return { args: ['--resume', nativeSessionId], resumed: true, canResume: true, resumeReason: '' };
    if (providerId === 'codex') return { args: ['resume', nativeSessionId], resumed: true, canResume: true, resumeReason: '' };
    if (providerId === 'antigravity') return { args: ['--resume', nativeSessionId], resumed: true, canResume: true, resumeReason: '' };
    if (providerId === 'kiro') return { args: ['chat', '--resume'], resumed: true, canResume: true, resumeReason: '' };
    return { args: [], resumed: false, canResume: false, resumeReason: '' };
  }
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
    if (command === 'runtimes') return actionResult( 200, { runtimes: runtimes.status() });
    if (command === 'cleanup-runtimes') {
      const data = input;
      return actionResult( 200, runtimes.cleanup(data.kind));
    }
    if (command === 'check-runtimes') return actionResult( 200, { updates: await runtimes.checkUpdates() });
    const runtimeRoute = variant;
    if (command === 'runtime-operation') {
      const [, name, action] = runtimeRoute;
      if (action === 'uninstall') { runtimes.uninstall(name); return actionResult( 200, { runtimes: runtimes.status() }); }
      if (action === 'install') { runtimes.start(name, { user: true }).catch(() => {}); return actionResult( 202, { runtimes: runtimes.status() }); }
      const data = input; await runtimes.rollback(name, data.version);
      return actionResult( 200, { runtimes: runtimes.status() });
    }
    if (command === 'cli-command') {
      const data = input, item = instances.get(data.id);
      if (!item) return actionResult( 404, { error: '配置不存在' });
      if (!item.systemMode && (!item.provider || item.provider === 'kiro')) await prepareKiro(item, ensureProfile(item.id));
      const provider = providerFor(item);
      if (!provider.binary) return actionResult(400, { error: '此配置由 Fox 管理连接' });
      const resume = data.login ? { args: [], resumed: false, canResume: false, resumeReason: '' } : resolveResume(provider.id, item, data);
      if (item.systemMode) {
        const env = {};
        if (!item.simulation) await applyProxy(item, env);
        if (provider.id === 'claude') return actionResult(200, { binary: resolveSystemBinary('claude'), env, unsetEnv: [], args: data.login ? ['auth', 'login'] : resume.args, ...resume });
        if (provider.id === 'antigravity') return actionResult(200, { binary: await resolveAntigravity(runtimes), env, args: data.login ? ['acp', '--login'] : resume.args, ...resume });
        return actionResult(200, { binary: resolveSystemBinary(provider.binary, item[provider.pathKey]), env, args: resume.args, ...resume });
      }
      const env = agentEnv(instanceHome(item.id), {});
      if (provider.id === 'claude') {
        ensureProfile(item.id);
        const isolated = claudeEnv(instanceHome(item.id), env);
        if (!item.simulation) await applyProxy(item, isolated);
        const binary = await resolveClaude(runtimes);
        return actionResult(200, { binary, env: isolated, unsetEnv: claudeTerminalUnset(), args: data.login ? ['auth', 'login'] : resume.args, ...resume });
      }
      if (provider.id === 'antigravity') {
        const binary = await resolveAntigravity(runtimes);
        const isolated = antigravityEnv(instanceHome(item.id), env);
        if (!item.simulation) await applyProxy(item, isolated);
        return actionResult(200, { binary, env: isolated, args: data.login ? ['acp', '--login'] : resume.args, ...resume });
      }
      const cliEnv = Object.fromEntries(['HOME', 'USERPROFILE', 'KIRO_HOME', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'APPDATA', 'LOCALAPPDATA'].map(key => [key, env[key]]));
      if (!item.simulation) await applyProxy(item, cliEnv);
      return actionResult(200, { binary: await runtimes.resolve(provider.binary, item[provider.pathKey]), env: cliEnv, args: resume.args, ...resume });
    }
  };
}
