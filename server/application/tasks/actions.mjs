import { ApplicationError } from '../../../shared/contracts/errors.js';
import { createTaskQueryActions } from '../queries/task-actions.mjs';
import { createQueueActions } from '../queues/actions.mjs';
import { createTaskControlActions } from './control-actions.mjs';
import { createTaskExecutionActions } from './execution-actions.mjs';

const sessionCommands = new Set(['prompt', 'compact', 'model', 'mode', 'cancel', 'steer']);

export function createTaskActions(deps) {
  const handlers = [createTaskQueryActions(deps), createQueueActions(deps), createTaskControlActions(deps), createTaskExecutionActions(deps)];
  return async request => {
    if (sessionCommands.has(request.operation)) {
      const sessionId = request.input?.sessionId;
      const accountModel = request.operation === 'model' && sessionId === null;
      if (!accountModel && (typeof sessionId !== 'string' || !sessionId.trim())) {
        throw new ApplicationError('请指定会话', { status: 400, code: 'invalid_input' });
      }
    }
    for (const handler of handlers) {
      const result = await handler(request);
      if (result !== undefined) return result;
    }
    throw new Error(`Unknown application operation: ${request.operation}`);
  };
}
