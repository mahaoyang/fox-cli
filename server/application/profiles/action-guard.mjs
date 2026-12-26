import { ApplicationError } from '../../../shared/contracts/errors.js';

const readOnly = new Set(['clear-preview', 'read-experts', 'read-work-state', 'get-task', 'model-options', 'get-defaults', 'proxy-diagnostics', 'proxy-exit', 'search-files', 'preview-file', 'session-preview', 'session-transcript', 'export-sessions', 'history-search', 'history']);

export function guardProfileActions({ instances, lifecycle, importingProfiles, interruptConnection }, execute, group) {
  return async request => {
    const { id, operation, input } = request, item = instances.get(id);
    if (!item) throw new ApplicationError('实例不存在', { status: 404 });
    const proxyOnlyUpdate = operation === 'update' && input && !input.importPath && !input.apiKey && (input.proxyUri !== undefined || input.proxyEnabled !== undefined);
    if (group === 'profiles' && ['delete', 'login', 'update'].includes(operation) && !proxyOnlyUpdate && lifecycle.isLocked(id)) throw new ApplicationError('会话正在处理，请稍后重试');
    if (!readOnly.has(operation)) {
      if (lifecycle.isProfileLocked(id) && !['cancel', 'permission', 'stop'].includes(operation)) throw new ApplicationError('配置正在处理，请稍后重试');
      if (importingProfiles.has(id) && operation !== 'stop') throw new ApplicationError('配置正在导入，请稍后重试');
    }
    const resolvedRequest = { ...request, item };
    const replacesCredentials = input?.importPath || input?.apiKey;
    const updatesProxy = input?.proxyUri !== undefined || input?.proxyEnabled !== undefined;
    if (group === 'profiles' && operation === 'update' && (replacesCredentials || updatesProxy)) {
      const interruptsStartup = proxyOnlyUpdate && input.proxyEnabled === false
        && item.proxyEnabled !== false && lifecycle.isLocked(id);
      const update = lifecycle.exclusive(id, () => execute(resolvedRequest), { allowBusy: Boolean(proxyOnlyUpdate) });
      if (interruptsStartup) {
        // Release a stalled connection operation after fencing new work.
        interruptConnection(id, new Error('代理配置已更新，已断开连接'));
      }
      return update;
    }
    return execute(resolvedRequest);
  };
}
