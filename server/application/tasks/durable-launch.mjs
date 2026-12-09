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

export function createDurableTaskLaunch({ store, createEndpoint, getSession, isLocked, executionEnvironment, changed }) {
  let shuttingDown = false;
  async function launch(scope, input, authorized) {
    const declaration = validate(input);
    if (shuttingDown || !authorized()) throw new Error('后台任务启动权限已过期，请从当前会话发起');
    const runtime = await store.prepareRuntime();
    if (shuttingDown || !authorized()) throw new Error('后台任务启动权限已过期，请从当前会话发起');
    const entry = getSession(scope.profileId, scope.sessionId);
    if (entry !== scope.entry || entry.archivedAt || entry.cwd !== scope.cwd || isLocked(scope.profileId, scope.sessionId)) {
      throw new Error('原会话已变更，无法登记后台任务');
    }
    const source = scope.tools.get(declaration.toolId);
    if (!source || !readMounts(entry.workState?.mounts).selectedTools.includes(declaration.toolId)) {
      throw new Error('任务来源未挂载到当前会话');
    }
    const task = store.submit({ ...scope, toolId: declaration.toolId, source }, declaration, executionEnvironment(scope.profileId), runtime);
    changed(scope.profileId, scope.sessionId);
    return task;
  }

  const endpoint = createEndpoint(launch);
  return {
    async forPrompt(profileId, entry, tools) {
      if (shuttingDown || !entry.cwd || !tools.size) return;
      const grant = await endpoint.grant({ profileId, sessionId: entry.sessionId, entry, cwd: entry.cwd, tools });
      if (!grant) return;
      return {
        dispose: grant.dispose,
        text: `[Fox 跨退出后台任务]
仅当任务需在退出 Fox 后继续时，前台运行下列命令并从 stdin 传 JSON（本轮有效，勿转述）：
${grant.command}
字段 requestId(UUID，重试沿用)、toolId、kind(render|preview|job)、title、command、args[]；预览须前台常驻。结果在 Fox 面板，不会唤起新轮次。
toolId：${[...tools].map(([id, label]) => `${id}=${label}`).join('；')}`,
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
    close: endpoint.close,
  };
}
