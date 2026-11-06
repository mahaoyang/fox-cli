// Transport only: the server is the sole queue consumer. Controls for a
// conversation are ordered; pause invalidates resumes still waiting to send.
export function createQueueClient({ api, resources, persist, onSnapshot, report }) {
  const controls = new Map();
  function controlFor(key) {
    if (!controls.has(key)) controls.set(key, { epoch: 0, pending: Promise.resolve() });
    return controls.get(key);
  }
  function schedule(item, sessionId, action, reason) {
    if (!item || !sessionId) return Promise.resolve();
    const key = `${item.id}:${sessionId}`, control = controlFor(key);
    if (action === 'pause') control.epoch++;
    const epoch = control.epoch;
    const request = control.pending.catch(() => {}).then(async () => {
      if (action === 'resume') {
        if (epoch !== control.epoch) return;
        persist();
        if (!await resources.flush()) throw new Error('保存中...');
        if (epoch !== control.epoch) return;
      }
      const snapshot = await api(`/api/instances/${item.id}/queue`, 'POST', { sessionId, action, ...(reason ? { reason } : {}) });
      onSnapshot(item, snapshot);
    });
    control.pending = request;
    const cleanup = () => { if (control.pending === request) controls.delete(key); };
    request.then(cleanup, cleanup);
    return request;
  }
  function resume(item, sessionId) {
    const key = `${item?.id}:${sessionId}`;
    return schedule(item, sessionId, 'resume').catch(error => report(error, key));
  }
  function pause(item, sessionId, reason) { return schedule(item, sessionId, 'pause', reason); }
  return { resume, pause };
}
