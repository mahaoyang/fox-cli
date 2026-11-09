import { api } from './api.js';

const endpoint = ({ id, sessionId }) =>
  `/api/instances/${encodeURIComponent(id)}/live?sessionId=${encodeURIComponent(sessionId)}`;

// Keep transport and document subscriptions outside the graph renderer.
export function createFlowLiveClient({ selected, receive, reportError }) {
  async function load() {
    const item = selected();
    if (!item?.sessionId) return;
    try {
      receive(await api(endpoint(item)), item.key);
    } catch (error) {
      reportError(error, item.key);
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
    async settings(item, autoRespond) {
      const state = await api(endpoint(item), 'POST', { autoRespond });
      receive(state, item.key);
    },
    annotate: (item, annotation) => api(endpoint(item), 'POST', { annotation }),
    dispose() {
      document.removeEventListener('fox-live', update);
      document.removeEventListener('fox-live-reconnect', load);
    }
  };
}
