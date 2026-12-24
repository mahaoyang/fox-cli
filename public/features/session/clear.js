import { api } from '../../core/api.js';
import { $, confirmAction, toast } from '../../ui/dom.js';

export function createClearConversation({ selected, conversationScope, resources, saveDraft, applyCreatedSession, focusPromptInput, stagedCount, waitForStaged }) {
  const pending = new Set();
  const isClearing = key => pending.has(key);

  async function clearConversation({ reset = false, slash = false, item = selected(), sessionId = item?.sessionId, confirm = false } = {}) {
    if (!sessionId) return;
    const key = `${item.id}:${sessionId}`;
    if (isClearing(key)) return;
    const title = item.conversations?.find(row => row.sessionId === sessionId)?.title || '会话';
    const current = conversationScope.capture(), signal = conversationScope.signal();
    const base = `/api/instances/${item.id}`;
    const query = new URLSearchParams({ sessionId, scope: reset ? 'account' : 'conversation' });
    const tab = [...document.querySelectorAll('.session-tab')].find(node => node.dataset.profile === item.id && node.dataset.tabSession === sessionId);
    const input = $('#prompt-input');
    let consumedSlash = false;
    pending.add(key);
    tab?.setAttribute('aria-busy', 'true');
    try {
      if (reset) await waitForStaged(key);
      if (!await resources.flush(key)) return;
      let scopeChanged = false;
      while (current()) {
        const preview = await api(`${base}/clear?${query}`, 'GET', undefined, { signal });
        if (!current()) return;
        const queued = preview.queued + preview.sessions.reduce((count, session) => count + stagedCount(session), 0);
        if (confirm || reset || scopeChanged || preview.branches > 1 || preview.running || queued) {
          const impact = reset
            ? '保留聊天记录。当前账户将开启新的上下文，待发消息保留并暂停。'
            : `清空这场对话在 ${preview.branches} 个 CLI／账户中的聊天记录和续接上下文。`;
          const running = preview.running ? `将停止 ${preview.running} 个进行中的会话任务。` : '';
          const discarded = !reset && queued ? `将移除 ${queued} 条待发消息。` : '';
          if (!await confirmAction({
            signal, title: reset ? '重置当前账户上下文' : confirm ? `清空「${title}」` : '清空当前对话', danger: !reset,
            confirmLabel: reset ? '重置上下文' : '清空消息',
            body: `<p>${impact}</p><p>${running}${discarded}工作目录、附件和独立后台任务保留。</p>`,
          }) || !current()) return;
        }
        if (slash && !consumedSlash && input.value.trim() === '/clear') {
          input.value = '';
          consumedSlash = true;
          saveDraft();
          if (!await resources.flush(key) || !current()) return;
        }
        tab?.classList.add('is-working');
        try {
          const result = await api(`${base}/${reset ? 'reset-context' : 'clear'}`, 'POST', { sessionId, preview });
          consumedSlash = false;
          applyCreatedSession(item, result, current() && item.sessionId === sessionId);
          if (selected()?.id === item.id && item.sessionId === result.sessionId) focusPromptInput();
          return;
        } catch (error) {
          if (error.code !== 'clear_scope_changed') throw error;
          scopeChanged = true;
          tab?.classList.remove('is-working');
        }
      }
    } catch (error) {
      if (current()) toast(error);
    } finally {
      if (consumedSlash && current() && !input.value) {
        input.value = '/clear';
        saveDraft();
      }
      pending.delete(key);
      tab?.classList.remove('is-working');
      tab?.removeAttribute('aria-busy');
    }
  }
  return { clearConversation, isClearing };
}
