import appInfo from '../../../shared/app-info.cjs';
import appUpdate from '../../../shared/app-update.cjs';
import { actionResult } from '../result.mjs';

export function createUpdateActions({  }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
    if (command === 'app-version') return actionResult( 200, { current: appInfo.version });
    if (command === 'check-update') return actionResult( 200, await appUpdate.checkUpdate(appInfo.version));
  };
}
