// A reconnect starts with a fresh snapshot. Its cursor belongs to this
// connection only and can move backwards when the backend restarts.
export function connectProfileEvents(profileId, isCurrent) {
  const source = new EventSource(`/api/events/${encodeURIComponent(profileId)}?format=envelope`);
  const handlers = new Map();
  let cursor = null;

  function on(type, handler) {
    if (handlers.has(type)) {
      handlers.get(type).push(handler);
      return;
    }
    const listeners = [handler];
    handlers.set(type, listeners);
    source.addEventListener(type, raw => {
      if (!isCurrent(source)) return;
      const event = JSON.parse(raw.data);
      if (event.profileId !== profileId || event.type !== type || !Number.isSafeInteger(event.eventId)) return;
      if (type !== 'ready' && (cursor === null || event.eventId <= cursor)) return;
      cursor = event.eventId;
      for (const accept of listeners) accept(event.payload, event);
    });
  }

  return { source, on };
}
