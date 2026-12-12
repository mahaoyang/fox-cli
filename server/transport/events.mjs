import { createEventPackets } from './event-packet.mjs';

export const SESSION_REPLY_STREAM = Symbol('session-replies');

// Own the HTTP subscription lifetime. Business code sees only close(id).
export function createEventStreams({ streams, runtimeResources, eventPackets = createEventPackets(), exists }) {
  function attach(req, res, id, ready, { envelope = false, lease = true, initialEvents = [] } = {}) {
    req.socket.setNoDelay(true);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
    if (envelope) eventPackets.enable(res);
    res.flushHeaders();
    res.write(eventPackets.format(res, eventPackets.packet(id, 'ready', ready)));
    for (const [type, payload] of initialEvents) res.write(eventPackets.format(res, eventPackets.packet(id, type, payload)));
    if (!streams.has(id)) streams.set(id, new Set());
    streams.get(id).add(res);
    if (lease) runtimeResources.attached(id);
    res.on('close', () => {
      streams.get(id)?.delete(res);
      if (!streams.get(id)?.size) { streams.delete(id); if (lease && exists(id)) runtimeResources.detached(id); }
    });
  }
  function close(id) { for (const response of streams.get(id) || []) response.end(); streams.delete(id); }
  return { attach, close, closeAll: () => { for (const id of streams.keys()) close(id); } };
}
