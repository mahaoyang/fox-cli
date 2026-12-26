import { $, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { expertLimits } from '../../../shared/contracts/expert.js';

export function initSessionRename({ state, renderSessions, conversationScope }) {
  $('#session-tabs').ondblclick = event => {
    const tab = event.target.closest('.session-tab.active');
    if (tab && event.target.closest('.tab-label')) rename(tab);
  };
  // The context menu can rename any tab, including sessions of other accounts.
  $('#session-tabs').addEventListener('session-rename', event => rename(event.target));
  function rename(tab) {
    const title = tab.querySelector('.tab-label');
    const item = state.instances.find(profile => profile.id === tab.dataset.profile);
    const entry = item?.conversations?.find(c => c.sessionId === tab.dataset.tabSession);
    if (!entry || title.querySelector('input')) return;
    const input = document.createElement('input'); input.className = 'session-title-input tab-label-input';
    input.dataset.sessionId = entry.sessionId; input.value = entry.title; input.maxLength = expertLimits.title; input.autocomplete = 'off'; input.setAttribute('aria-label', '会话名称');
    title.replaceChildren(input); input.focus(); input.select();
    const current = conversationScope.capture(), previous = entry.title;
    let finished = false;
    async function finish(cancel = false) {
      if (finished) return; finished = true;
      const value = input.value.trim();
      if (title.contains(input)) title.textContent = entry.title;
      if (cancel || !value || value === previous || value === entry.title) { renderSessions(); return; }
      try {
        const data = await api(`/api/instances/${item.id}/session-title`, 'PATCH', { sessionId: entry.sessionId, title: value });
        // A more recent rename may already have arrived on the workspace stream.
        if (entry.title === previous) entry.title = data.title;
        renderSessions();
      } catch (e) { if (current()) toast(e); }
    }
    input.onblur = () => void finish();
    input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void finish(); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void finish(true); } };
  }
}
