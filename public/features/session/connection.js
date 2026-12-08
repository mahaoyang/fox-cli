import { api } from '../../modules/api.js';
import { $ } from '../../modules/ui.js';

export function createConnectionController({ state, focused, stopGenerations, conversationScope, accountScope, render, renderAccount, refreshCredits, acceptInit, acceptSession, hasSessionLoad, refreshProfileModels }) {
  const connecting = new Map();
  async function ensureConnected(item, { accountOnly = false } = {}) {
    if (!item) return false;
    if (connecting.has(item.id)) return connecting.get(item.id);
    if (item.status === 'running') return true;
    const generation = stopGenerations.get(item.id) || 0;
    const isCurrentConversation = conversationScope.capture();
    const isCurrentAccount = accountScope.capture();
    const sessionId = item.sessionId || undefined;
    const task = (async () => {
      try {
        item.status = 'connecting';
        if (focused()?.id === item.id) $('#connection-error').classList.add('hidden');
        if (state.selected === item.id) render(); else renderAccount();
        const data = await api(`/api/instances/${item.id}/start`, 'POST', { sessionId, accountOnly, metadataOnly: true });
        if ((stopGenerations.get(item.id) || 0) !== generation) { item.status = 'stopped'; return false; }
        item.status = 'running';
        void refreshCredits(item.provider !== 'claude', item);
        if (state.selected === item.id && isCurrentConversation()) { if (data.init) acceptInit(data.init); if (data.session && data.sessionId === item.sessionId && !hasSessionLoad(item.id)) acceptSession(data.session); else void refreshProfileModels(item); }
        return true;
      } catch (error) {
        if ((stopGenerations.get(item.id) || 0) !== generation) { item.status = 'stopped'; return false; }
        item.status = 'error';
        if (focused()?.id === item.id && isCurrentAccount()) {
          $('#connection-error').textContent = /not logged in/i.test(error.message) ? '未登录，请获取登录链接或导入配置。' : error.message;
          $('#connection-error').classList.remove('hidden');
        }
        return false;
      } finally { if (state.selected === item.id) render(); else renderAccount(); }
    })();
    connecting.set(item.id, task);
    try { return await task; } finally { connecting.delete(item.id); }
  }
  return { ensureConnected };
}
