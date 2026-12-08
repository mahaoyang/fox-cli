import { api } from '../../modules/api.js';

const endpoint = ({ id, sessionId }) =>
  `/api/instances/${encodeURIComponent(id)}/live?sessionId=${encodeURIComponent(sessionId)}`;

// Keep transport and document subscriptions outside the graph renderer.
export function createFlowLiveClient({ selected, receive, reportError, kind = 'flow' }) {
  let loadRevision = 0;
  async function load() {
    const item = selected();
    if (!item?.sessionId) return;
    const revision = ++loadRevision;
    const current = () => {
      const target = selected();
      return revision === loadRevision && target?.key === item.key && target.viewRevision === item.viewRevision;
    };
    try {
      const snapshot = await api(endpoint(item));
      if (current()) receive(snapshot, item.key);
    } catch (error) {
      if (current()) reportError(error, item.key);
    }
  }
  function update(event) {
    const item = selected();
    if (event.detail.id === item?.id && event.detail.sessionId === item.sessionId) {
      receive(event.detail, item.key);
    }
  }
  document.addEventListener('fox-live', update);
  document.addEventListener('fox-live-reconnect', load);
  return {
    load,
    instruction: (item) => api(`${endpoint(item)}&instruction=1&kind=${encodeURIComponent(kind)}`),
    annotate: (item, annotation) => api(endpoint(item), 'POST', { annotation }),
    dispose() {
      document.removeEventListener('fox-live', update);
      document.removeEventListener('fox-live-reconnect', load);
    }
  };
}
