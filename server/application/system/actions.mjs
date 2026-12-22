import { dispatchTo } from '../dispatch.mjs';
import { createAccountRegistrationActions } from '../profiles/registration-actions.mjs';
import { createUpdateActions } from './update-actions.mjs';
import { createSettingsActions } from './settings-actions.mjs';
import { createMaintenanceActions } from './maintenance-actions.mjs';
import { createReleaseActions } from '../connections/release-actions.mjs';
import { createRuntimeActions } from './runtime-actions.mjs';

export function createApplicationActions(deps) {
  return dispatchTo([
    createAccountRegistrationActions(deps),
    createUpdateActions(deps),
    createSettingsActions(deps),
    createMaintenanceActions(deps),
    createReleaseActions(deps),
    createRuntimeActions(deps),
  ]);
}
