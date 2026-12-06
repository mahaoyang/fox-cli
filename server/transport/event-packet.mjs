// Event IDs are monotonic within one server process. A ready snapshot starts
// every subscription, so clients may reset their cursor after a server restart.
export function createEventPackets() {
  const subscribers = new WeakSet();
  let lastEventId = 0;

  function packet(profileId, type, payload) {
    const eventId = type === 'ready' ? lastEventId : ++lastEventId;
    const envelope = {
      eventId, profileId, type, payload,
      sessionId: payload?.sessionId ?? null,
      taskId: payload?.taskId ?? null,
    };
    return {
      legacy: `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`,
      envelope: `id: ${eventId}\nevent: ${type}\ndata: ${JSON.stringify(envelope)}\n\n`,
    };
  }

  return {
    packet,
    enable: response => subscribers.add(response),
    format: (response, frames) => subscribers.has(response) ? frames.envelope : frames.legacy,
  };
}
