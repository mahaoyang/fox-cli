import { actionResult } from '../result.mjs';

export function createQueueActions({ queueService }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'control-queue') {
        const data = input;
        if (data.action === 'pause') queueService.pause(id, data.sessionId, data.reason === 'editing' ? 'editing' : 'user', data.commandId || null, data.editToken || null);
        else if (data.action === 'finish-edit') queueService.finishEditing(id, data.sessionId, data.editToken || null);
        else if (data.action === 'resume') queueService.resume(id, data.sessionId);
        else return actionResult( 400, { error: '无效队列操作' });
        return actionResult( 200, queueService.snapshot(id, data.sessionId));
      }
  };
}
