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

// Release callers whose provider never confirmed the stop. The request stays pending, so the session remains occupied.
export function settleUnconfirmed(requests) {
  let settled = false;
  for (const request of requests) {
    const error = pendingResultError(request.method, new Error('提供商未确认停止'));
    if (!error.cause || request.unconfirmed) continue;
    request.unconfirmed = true;
    request.reject(error);
    settled = true;
  }
  return settled;
}
