import { ApplicationError } from '../../../shared/contracts/errors.js';

export function createModeService({ runner, conversations, lifecycle, reconnectSession, rpc }) {
  function change(item, sessionId, { modeId, requestId }) {
    const id = item.id;
    const entry = conversations.get(id)?.get(sessionId);
    if (!entry || entry.archivedAt) throw new ApplicationError('请先选择可用会话');
    if (typeof modeId !== 'string' || !modeId.trim()) {
      throw new ApplicationError('请选择有效的模式', { code: 'invalid_input', status: 400 });
    }
    if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('会话正在处理');
    return runner.start(id, sessionId, 'mode', async () => {
      if (entry.disconnected) await reconnectSession(id, entry);
      return rpc(id, 'session/set_mode', { sessionId, modeId });
    }, { taskId: requestId }).promise;
  }
  return { change };
}
