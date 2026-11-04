import { createAccountDefaultActions } from '../accounts/default-actions.mjs';
import { createProxyActions } from '../connections/proxy-actions.mjs';
import { createAccountProfileActions } from '../accounts/profile-actions.mjs';
import { createLoginActions } from '../accounts/login-actions.mjs';
import { createConnectionActions } from '../connections/actions.mjs';

export function createProfileActions(deps) {
  const handlers = [createAccountDefaultActions(deps), createProxyActions(deps), createAccountProfileActions(deps), createLoginActions(deps), createConnectionActions(deps)];
  return async request => {
    for (const handler of handlers) {
      const result = await handler(request);
      if (result !== undefined) return result;
    }
    throw new Error(`Unknown application operation: ${request.operation}`);
  };
}
