import { actionResult } from '../result.mjs';

export function createQueueActions({ queueService }) {
  return async ({ operation: command, input = {}, id }) => {
      if (command === 'control-queue') {
        const data = input;
        const entry = queueService.requireSession(id, data.sessionId);
        if (data.action === 'pause') queueService.pause(id, data.sessionId, data.reason === 'editing' ? 'editing' : 'user', data.commandId || null, data.editToken || null);
        else if (data.action === 'renew-edit') queueService.renewEditing(id, data.sessionId, data.commandId || null, data.editToken || null);
        else if (data.action === 'finish-edit') queueService.finishEditing(id, data.sessionId, data.editToken || null);
        else if (data.action === 'wake') queueService.workChanged(id, data.sessionId);
        else if (data.action === 'resume') queueService.resume(id, data.sessionId);
        else return actionResult(400, { error: '无效队列操作' });
        if (['pause', 'resume'].includes(data.action) && data.reason !== 'editing') await queueService.saveControl(id, data.sessionId);
        if (queueService.requireSession(id, data.sessionId) !== entry) return actionResult(409, { error: '会话已替换' });
        return actionResult(200, queueService.snapshot(id, data.sessionId));
      }
  };
}
