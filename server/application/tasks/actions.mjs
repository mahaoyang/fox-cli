import { createTaskQueryActions } from '../queries/task-actions.mjs';
import { createQueueActions } from '../queues/actions.mjs';
import { createTaskControlActions } from './control-actions.mjs';
import { createTaskExecutionActions } from './execution-actions.mjs';

export function createTaskActions(deps) {
  const handlers = [createTaskQueryActions(deps), createQueueActions(deps), createTaskControlActions(deps), createTaskExecutionActions(deps)];
  return async request => {
    for (const handler of handlers) {
      const result = await handler(request);
      if (result !== undefined) return result;
    }
    throw new Error(`Unknown application operation: ${request.operation}`);
  };
}
