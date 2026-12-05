import { actionResult } from '../result.mjs';

export function createLoginActions({ loginProcesses, proxyProcesses, acpProcesses, sessions, publish, codexLogin, startLogin, stopChild }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'login') { if (item.systemMode) return actionResult(400, { error: '本机模式复用系统登录凭据，无需在 Fox 中登录' }); if (['antigravity', 'claude'].includes(item.provider)) return actionResult(400, { error: '请复制登录命令并在终端运行' }); if (['deepseek', 'ccr'].includes(item.provider)) return actionResult(400, { error: '请在编辑配置中设置 API Key，然后连接' }); if (item.simulation) return actionResult( 400, { error: '模拟配置无需登录，直接连接即可' }); await startLogin(item, input); return actionResult( 200, { ok: true }); }

      if (command === 'login-cancel') { if (item.provider === 'codex') await codexLogin.cancel(id); stopChild(loginProcesses, id); if (!acpProcesses.has(id)) stopChild(proxyProcesses, id); publish(id, 'login-exit', { cancelled: true }); publish(id, 'status', { status: acpProcesses.has(id) ? 'running' : 'stopped', sessionId: sessions.get(id) || null }); return actionResult( 200, { ok: true }); }

      if (command === 'login-input') { const data = input; const proc = loginProcesses.get(id); if (!proc) return actionResult( 409, { error: '登录流程未运行' }); proc.stdin.write(`${String(data.text || '').slice(0, 120)}\n`); return actionResult( 200, { ok: true }); }

  };
}
