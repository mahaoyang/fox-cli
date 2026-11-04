import { createAccountRegistrationActions } from '../accounts/registration-actions.mjs';
import { createUpdateActions } from './update-actions.mjs';
import { createSettingsActions } from './settings-actions.mjs';
import { createMaintenanceActions } from '../maintenance/actions.mjs';
import { createReleaseActions } from '../connections/release-actions.mjs';
import { createRuntimeActions } from './runtime-actions.mjs';

export function createApplicationActions(deps) {
  const handlers = [createAccountRegistrationActions(deps), createUpdateActions(deps), createSettingsActions(deps), createMaintenanceActions(deps), createReleaseActions(deps), createRuntimeActions(deps)];
  return async request => {
    for (const handler of handlers) {
      const result = await handler(request);
      if (result !== undefined) return result;
    }
    throw new Error(`Unknown application operation: ${request.operation}`);
  };
}
