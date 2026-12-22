import path from 'node:path';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';

export function createDeepseekStarter({ createDeepseekAdapter, deepseekCredentials, acpProcesses, conversations, assertProxy, stopChild, handleAcpLine, rememberModelCatalog, startProviderTask, attach, ready, publishPermission }) {
  async function startDeepseek(item, env, { checkAborted = () => {} } = {}) {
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
    attach(item, adapter, 'API 连接已断开');
    try {
      const init = await adapter.call('initialize');
      const catalog = await adapter.call('fox/modelOptions', item.settings);
      checkAborted();
      rememberModelCatalog('deepseek', catalog);
      return ready(item, init, catalog);
    } catch (error) { stopChild(acpProcesses, item.id); throw error; }
  }

  return startDeepseek;
}
