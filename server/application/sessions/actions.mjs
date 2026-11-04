import { createSessionTransferActions } from './transfer-actions.mjs';
import { createSessionFileActions } from './file-actions.mjs';
import { createHistoryQueryActions } from '../queries/history-actions.mjs';
import { createSessionEditActions } from './edit-actions.mjs';
import { createSessionLifecycleActions } from './lifecycle-actions.mjs';

export function createSessionActions(deps) {
  const handlers = [createSessionTransferActions(deps), createSessionFileActions(deps), createHistoryQueryActions(deps), createSessionEditActions(deps), createSessionLifecycleActions(deps)];
  return async request => {
    for (const handler of handlers) {
      const result = await handler(request);
      if (result !== undefined) return result;
    }
    throw new Error(`Unknown application operation: ${request.operation}`);
  };
}
