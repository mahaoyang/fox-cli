// No notification queue: feedback belongs to the view which requested it.
let context = () => '';
let current, generation = 0;
const listeners = new Set();
export function syncNotificationScope() {
  const next = context();
  if (next !== current) {
    current = next; generation++;
    for (const listener of listeners) listener();
  }
  return generation;
}
export function configureNotifications(readContext, dismiss) {
  context = readContext;
  listeners.add(dismiss);
  syncNotificationScope();
}
export function captureNotificationScope() { return syncNotificationScope(); }
export function notificationIsCurrent(scope) {
  return scope === undefined || scope === syncNotificationScope();
}
export function scopedNotificationError(error, scope) {
  const result = Object.assign(new Error(error.message, { cause: error }), error);
  Object.setPrototypeOf(result, Object.getPrototypeOf(error));
  result.name = error.name;
  result.notificationScope = scope;
  return result;
}
