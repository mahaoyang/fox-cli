import { ApplicationError } from './errors.js';

export const LIVE_PROTOCOL = 'fox-live/v1';
export const LIVE_OPERATIONS = Object.freeze([
  'storybook.replace',
  'flow.replace',
  'flow.patch',
  'node.update',
  'watch.create',
  'watch.stop',
  'check.update',
  'events.ack'
]);
export function liveError(message, code = 'invalid_request', status = 400) {
  return new ApplicationError(message, { code, status });
}
