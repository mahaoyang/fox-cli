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
仅在用户希望预览或独立任务在退出 Fox 后继续时使用。需要本轮马上读结果、凭据或交互的步骤继续使用原有执行方式。以下入口只在本轮有效，请勿转述凭据。
在前台短调用以下命令，将任务声明 JSON 写到标准输入。登记成功后，该任务由 Fox 面板管理，不再从原生后台重复启动。
${grant.command}
JSON 字段为 requestId（为这次意图生成 UUID，超时仅用相同 ID 和相同参数核对）、toolId（见下表）、kind（render、preview 或 job）、title（可辨识的简短名称）、command（可执行文件）、args（参数数组）。工作目录由会话固定。预览命令在宿主内保持前台运行，禁止自守护化。使用独立且有时限的探测确认预览可用。任务结束后到面板看结果，宿主不会自动发起新模型轮次。
${[...tools].map(([id, label]) => `- ${id} · ${label}`).join('\n')}`,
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
