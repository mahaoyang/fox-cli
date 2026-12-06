// A slow subscriber must reconnect rather than grow the backend heap indefinitely.
export function createEventPublisher({ streams, eventPackets, maxBufferedBytes = 1024 * 1024 }) {
  return (id, event, data) => {
    const listeners = streams.get(id);
    if (!listeners?.size) return;
    const frames = eventPackets?.packet(id, event, data);
    const legacy = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const response of listeners) {
      try {
        if (response.destroyed) { listeners.delete(response); continue; }
        const packet = frames ? eventPackets.format(response, frames) : legacy;
        if (response.writableLength + Buffer.byteLength(packet) > maxBufferedBytes) {
          response.destroy(); listeners.delete(response); continue;
        }
        response.write(packet);
      } catch {
        // A broken connection must not interrupt other subscribers or CLI input.
        listeners.delete(response);
        try { response.destroy(); } catch {}
      }
    }
  };
}
