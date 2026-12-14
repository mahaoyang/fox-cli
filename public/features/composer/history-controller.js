import { createPromptHistory } from './prompt-history.js';
import { renderUserText } from '../../modules/attachment-view.js';
import { api } from '../../modules/api.js';
import { toast } from '../../modules/ui.js';

// Owns history loading, management and preview; the composer only supplies its boundary.
export function createComposerHistory({ input, selected, confirm }) {
  const cache = new Map(), loads = new Map();
  let generation = 0;
  const preview = document.createElement('div');
  preview.className = 'prompt-history-preview hidden';
  preview.setAttribute('role', 'status');
  preview.setAttribute('aria-label', '历史命令预览，点击或 Enter 确认，Esc 取消');
  input.parentElement.append(preview);
  const navigation = createPromptHistory({ input, scope: () => `${selected()?.id}:${selected()?.sessionId}`,
    entries: () => (cache.get(`${selected()?.id}:${selected()?.sessionId}`) || []).map(row => row.text),
    confirm(text) {
      confirm(text);
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      input.scrollTop = input.scrollHeight;
    },
    preview: text => {
      preview.innerHTML = text === null ? '' : renderUserText(text.replace(/\s*\r?\n\s*/g, ' ↵ '));
      preview.classList.toggle('hidden', text === null);
      input.classList.toggle('is-history-preview', text !== null);
    },
  });
  preview.addEventListener('pointerdown', event => event.preventDefault());
  preview.addEventListener('click', () => { navigation.accept(); input.focus(); });
  async function load(profileId, sessionId) {
    const id = `${profileId}:${sessionId}`;
    const version = (loads.get(id) || 0) + 1; loads.set(id, version);
    const data = await api(`/api/prompt-history?profileId=${encodeURIComponent(profileId)}&sessionId=${encodeURIComponent(sessionId)}`);
    if (loads.get(id) === version) cache.set(id, data.entries);
    return data.entries;
  }
  input.addEventListener('focus', () => {
    const item = selected();
    if (item?.id && item?.sessionId) void load(item.id, item.sessionId).catch(() => {});
  });
  return {
    handle: navigation.handle,
    async record(text, item = selected()) {
      if (!item?.id || !item.sessionId || !text.trim()) return;
      try { await api('/api/prompt-history', 'POST', { profileId: item.id, sessionId: item.sessionId, text }, { retry: false }); await load(item.id, item.sessionId); }
      catch (error) { toast(error, { prefix: '历史命令保存失败：', suffix: '' }); }
    },
  };
}
