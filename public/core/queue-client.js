// Transport only: the server is the sole queue consumer. Controls for a
// conversation are ordered; pause invalidates resumes still waiting to send.
export function createQueueClient({ api, resources, persist, onSnapshot, report }) {
  const controls = new Map();
  function controlFor(key) {
    if (!controls.has(key)) controls.set(key, { epoch: 0, pending: Promise.resolve() });
    return controls.get(key);
  }
  function schedule(item, sessionId, action, reason, commandId, editToken) {
    if (!item || !sessionId) return Promise.resolve();
    const key = `${item.id}:${sessionId}`, control = controlFor(key);
    if (action === 'pause') control.epoch++;
    const epoch = control.epoch;
    const request = control.pending.catch(() => {}).then(async () => {
      if (action === 'resume' || action === 'wake' || action === 'finish-edit') {
        if (action === 'resume' && epoch !== control.epoch) return;
        persist(key);
        if (!await resources.flush(key)) throw new Error('保存中...');
        if (action === 'resume' && epoch !== control.epoch) return;
      }
      const snapshot = await api(`/api/instances/${item.id}/queue`, 'POST', { sessionId, action, ...(reason ? { reason } : {}), ...(commandId ? { commandId } : {}), ...(editToken ? { editToken } : {}) });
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
  function pause(item, sessionId, reason, commandId, editToken) { return schedule(item, sessionId, 'pause', reason, commandId, editToken); }
  function finishEditing(item, sessionId, editToken) { return schedule(item, sessionId, 'finish-edit', null, null, editToken); }
  function renewEditing(item, sessionId, commandId, editToken) { return schedule(item, sessionId, 'renew-edit', null, commandId, editToken); }
  return { resume, pause, finishEditing, renewEditing, wake: (item, sid) => schedule(item, sid, 'wake').catch(error => report(error, `${item?.id}:${sid}`)) };
}
