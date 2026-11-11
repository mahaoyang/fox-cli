import { providerFor } from '../../../shared/policies/providers.js';
import { actionResult } from '../result.mjs';
import { agentEnv } from '../../infrastructure/processes/agent-env.mjs';

export function createRuntimeActions({ instances, instanceHome, ensureProfile, runtimes, prepareKiro }) {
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
      if (!item.provider || item.provider === 'kiro') await prepareKiro(item, ensureProfile(item.id));
      const provider = providerFor(item);
      const env = agentEnv(instanceHome(item.id), {});
      if (item.provider === 'factory') { env.HOME = instanceHome(item.id); env.USERPROFILE = env.HOME; }
      return actionResult( 200, { binary: item.provider === 'factory' ? await runtimes.resolve('droid') : await runtimes.resolve(provider.binary, item[provider.pathKey]), env: Object.fromEntries(['HOME', 'USERPROFILE', 'KIRO_HOME', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'APPDATA', 'LOCALAPPDATA'].map(key => [key, env[key]])) });
    }
  };
}
