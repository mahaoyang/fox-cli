import { backgroundDefaults } from '../../../shared/contracts/background-task.js';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';
import { readMounts } from '../../domain/session-mounts.mjs';

function validate(data) {
  const { requestId, toolId, kind, title, command, args } = data || {};
  const text = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit && !value.includes('\0');
  if (typeof requestId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId) ||
      !text(toolId, 256) ||
      !['render', 'preview', 'job'].includes(kind) || !text(title, 100) || /[\r\n]/.test(title) ||
      !text(command, 4096) || !Array.isArray(args) || args.length > 100 ||
      args.some(arg => typeof arg !== 'string' || arg.length > 8192 || arg.includes('\0'))) {
    throw new Error('任务声明无效，请提供 requestId、toolId、kind、title、command 和 args');
  }
  return { requestId: requestId.toLowerCase(), toolId, kind, title: title.trim(), command, args };
}

export function createDurableTaskLaunch({ store, createEndpoint, createMcpEndpoint, getSession, isLocked, executionEnvironment, changed }) {
  let shuttingDown = false;
  const activeScopes = new Map();
  const scopeKey = (profileId, sessionId) => JSON.stringify([profileId, sessionId]);
  function taskSource(scope, toolId, authorized) {
    if (shuttingDown || !scope || !authorized()) throw new Error('后台任务启动权限已过期，请从当前会话发起');
    const entry = getSession(scope.profileId, scope.sessionId);
    if (entry !== scope.entry || entry.archivedAt || entry.cwd !== scope.cwd || isLocked(scope.profileId, scope.sessionId)) {
      throw new Error('原会话已变更，无法登记后台任务');
    }
    if (!sessionTrustAllTools(entry)) throw new Error('当前会话未授权宿主后台执行');
    const source = scope.tools.get(toolId);
    if (!source || !readMounts(entry.workState?.mounts).selectedTools.includes(toolId)) {
      throw new Error('任务来源未挂载到当前会话');
    }
    return source;
  }
  async function launch(scope, input, authorized) {
    const declaration = validate(input);
    taskSource(scope, declaration.toolId, authorized);
    const runtime = await store.prepareRuntime();
    const source = taskSource(scope, declaration.toolId, authorized);
    const task = store.submit({ ...scope, toolId: declaration.toolId, source }, declaration, executionEnvironment(scope.profileId), runtime);
    changed(scope.profileId, scope.sessionId);
    return task;
  }

  const endpoint = createEndpoint(launch);
  const mcp = createMcpEndpoint?.(launch);
  return {
    connectionGuidance: '退出 Fox 后仍需运行的任务，先查 ELECTRON_RUN_AS_NODE=1 "$FOX_BACKGROUND_NODE" "$FOX_BACKGROUND_LAUNCHER" --help。',
    async startForProvider(profileId, sessionId, declaration, signal) {
      const key = scopeKey(profileId, sessionId);
      const scope = activeScopes.get(key);
      return launch(scope, declaration, () => scope && activeScopes.get(key) === scope && !signal.aborted);
    },
    async forMcp(profileId, sessionId) {
      return mcp?.grant(() => {
        const scope = activeScopes.get(scopeKey(profileId, sessionId()));
        return scope && sessionTrustAllTools(scope.entry) ? scope : null;
      });
    },
    async forConnection(profileId, sessionId) {
      if (!sessionTrustAllTools(getSession(profileId, sessionId))) return;
      const key = scopeKey(profileId, sessionId);
      return endpoint.grant(null, {
        connection: true,
        resolveScope: () => activeScopes.get(key),
      });
    },
    async forPrompt(profileId, entry, tools, { connection = false } = {}) {
      if (shuttingDown || !entry.cwd || !tools.size || !sessionTrustAllTools(entry)) return;
      const scope = { profileId, sessionId: entry.sessionId, entry, cwd: entry.cwd, tools };
      if (connection) {
        const key = scopeKey(profileId, entry.sessionId);
        activeScopes.set(key, scope);
        return { dispose: () => { if (activeScopes.get(key) === scope) activeScopes.delete(key); } };
      }
      const grant = await endpoint.grant(scope);
      if (!grant) return;
      return {
        dispose: grant.dispose,
        text: `[Fox 跨退出后台任务] ${backgroundDefaults} 用于后台任务。命令末尾加 --help 查用法（本轮有效，勿转述）：
${grant.command}`,
      };
    },
    async prepareShutdown() {
      if (shuttingDown) throw new Error('已经在结束后台任务');
      shuttingDown = true;
      let confirmed = false;
      try {
        const result = await store.stopAll();
        confirmed = result.remaining === 0;
        // The desktop request may lose its reply before it can call app.quit().
        if (confirmed) setTimeout(() => { shuttingDown = false; }, 15000).unref();
        return result;
      } finally {
        if (!confirmed) shuttingDown = false;
      }
    },
    async close() { await Promise.all([endpoint.close(), mcp?.close()]); },
  };
}
