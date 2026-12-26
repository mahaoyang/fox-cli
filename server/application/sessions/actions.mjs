import { createExpertActions } from './expert-sessions.mjs';
import { dispatchTo } from '../dispatch.mjs';
import { createSessionTransferActions } from './transfer-actions.mjs';
import { createSessionFileActions } from './file-actions.mjs';
import { createHistoryQueryActions } from './history-actions.mjs';
import { createSessionEditActions } from './edit-actions.mjs';
import { createSessionLifecycleActions } from './lifecycle-actions.mjs';

export function createSessionActions(deps) {
  return dispatchTo([
    createSessionTransferActions(deps),
    createSessionFileActions(deps),
    createHistoryQueryActions(deps),
    createExpertActions(deps),
    createSessionEditActions(deps),
    createSessionLifecycleActions(deps),
  ]);
}
