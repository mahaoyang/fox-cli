// Own the HTTP subscription lifetime. Business code sees only close(id).
export function createEventStreams({ streams, runtimeResources, exists }) {
  function attach(req, res, id, ready) {
    req.socket.setNoDelay(true);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
    res.flushHeaders(); res.write(`event: ready\ndata: ${JSON.stringify(ready)}\n\n`);
    if (!streams.has(id)) streams.set(id, new Set());
    streams.get(id).add(res); runtimeResources.attached(id);
    res.on('close', () => {
      streams.get(id)?.delete(res);
      if (!streams.get(id)?.size) { streams.delete(id); if (exists(id)) runtimeResources.detached(id); }
    });
  }
  function close(id) { for (const response of streams.get(id) || []) response.end(); streams.delete(id); }
  return { attach, close };
}
