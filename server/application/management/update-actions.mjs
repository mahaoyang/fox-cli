import appInfo from '../../../shared/app-info.cjs';
import { actionResult } from '../result.mjs';

export function createUpdateActions({ checkUpdate }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
    if (command === 'app-version') return actionResult( 200, { current: appInfo.version });
    if (command === 'check-update') return actionResult( 200, await checkUpdate(appInfo.version));
  };
}
