// Transport only: the server is the sole queue consumer.
export function createQueueClient({ api, resources, persist, onSnapshot, report }) {
  const starting = new Map();
  async function resume(item, sessionId) {
    if (!item || !sessionId) return;
    const key = `${item.id}:${sessionId}`;
    if (starting.has(key)) return starting.get(key);
    const request = (async () => {
      persist();
      if (!await resources.flush()) throw new Error('会话状态尚未保存，请重试');
      const snapshot = await api(`/api/instances/${item.id}/queue`, 'POST', { sessionId, action: 'resume' });
      onSnapshot(item, snapshot);
    })().catch(error => report(error, key)).finally(() => starting.delete(key));
    starting.set(key, request);
    return request;
  }
  async function pause(item, sessionId) {
    if (!item || !sessionId) return;
    const pending = starting.get(`${item.id}:${sessionId}`);
    if (pending) await pending;
    const snapshot = await api(`/api/instances/${item.id}/queue`, 'POST', { sessionId, action: 'pause' });
    onSnapshot(item, snapshot);
  }
  return { resume, pause };
}
