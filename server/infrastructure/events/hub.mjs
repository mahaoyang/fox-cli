// A slow subscriber must reconnect rather than grow the backend heap indefinitely.
export function createEventPublisher({ streams, maxBufferedBytes = 1024 * 1024 }) {
  return (id, event, data) => {
    const listeners = streams.get(id);
    if (!listeners?.size) return;
    const packet = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const packetBytes = Buffer.byteLength(packet);
    for (const response of listeners) {
      try {
        if (response.destroyed) { listeners.delete(response); continue; }
        if (response.writableLength + packetBytes > maxBufferedBytes) {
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
