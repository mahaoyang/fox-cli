import { dispatchTo } from '../dispatch.mjs';
import { createAccountDefaultActions } from './default-actions.mjs';
import { createProxyActions } from '../network/proxy-actions.mjs';
import { createAccountProfileActions } from './edit-actions.mjs';
import { createLoginActions } from './login-actions.mjs';
import { createConnectionActions } from '../connections/actions.mjs';

export function createProfileActions(deps) {
  return dispatchTo([
    createAccountDefaultActions(deps),
    createProxyActions(deps),
    createAccountProfileActions(deps),
    createLoginActions(deps),
    createConnectionActions(deps),
  ]);
}
