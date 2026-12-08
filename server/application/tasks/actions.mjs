import { ApplicationError, QUEUE_BUSY } from '../../../shared/contracts/errors.js';
import { createTaskQueryActions } from '../queries/task-actions.mjs';
import { createQueueActions } from '../queues/actions.mjs';
import { createTaskControlActions } from './control-actions.mjs';
import { createTaskExecutionActions } from './execution-actions.mjs';

const executionCommands = new Set(['prompt', 'compact', 'model', 'mode']);
const sessionCommands = new Set([...executionCommands, 'cancel', 'steer', 'background-task']);

export function createTaskActions(deps) {
  const control = createTaskControlActions(deps);
  const execute = createTaskExecutionActions(deps);
  const handlers = [createTaskQueryActions(deps), createQueueActions(deps), control];
  return async request => {
    if (sessionCommands.has(request.operation)) {
      const sessionId = request.input?.sessionId;
      const accountModel = request.operation === 'model' && sessionId === null;
      if (!accountModel && (typeof sessionId !== 'string' || !sessionId.trim())) {
        throw new ApplicationError('请指定会话', { status: 400, code: 'invalid_input' });
      }
    }
    if (executionCommands.has(request.operation)) {
      const sessionId = request.input.sessionId;
      const taskId = request.operation === 'compact' && request.input.async ? request.input.jobId : request.input.requestId;
      if (sessionId && deps.queueService?.busy(request.id, sessionId) && !(taskId && deps.runner?.get(request.id, sessionId, taskId))) {
        throw new ApplicationError('当前会话正在执行队列，请将指令加入队列', { status: 409, code: QUEUE_BUSY });
      }
      return request.operation === 'mode' ? control(request) : execute(request);
    }
    for (const handler of handlers) {
      const result = await handler(request);
      if (result !== undefined) return result;
    }
    throw new Error(`Unknown application operation: ${request.operation}`);
  };
}
