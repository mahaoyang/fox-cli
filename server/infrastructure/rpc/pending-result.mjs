import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';

// Only mark operations whose effect may already have occurred on the provider.
const writeMethods = new Set([
  'session/prompt', 'session/compact', '_kiro/session/compact',
  'session/set_config_option', 'session/set_mode',
  'turn/start', 'thread/compact/start',
]);

export function pendingResultError(method, cause) {
  return writeMethods.has(method) ? new UnconfirmedResultError(cause) : cause;
}
