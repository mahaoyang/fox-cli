import { $, esc, toast } from '../../modules/ui.js';
import { browserPreference, rememberBrowserPreference } from '../../modules/preferences.js';
import { createTabReplies } from './tab-replies.js';
// Browser-style session tab strip: one ordered list across accounts, kept in a browser preference.
export function createSessionTabs({ state, selectInstance, loadSession, archiveSessionTab, switchLinkedTab }) {
  const tabKey = (profileId, sessionId) => `${profileId}:${sessionId}`;
  const replies = createTabReplies({
    tabKey,
    selectedKey: () => tabKey(state.selected, state.instances.find(profile => profile.id === state.selected)?.sessionId),
    onChange: renderReplyDots,
  });
  function renderReplyDots() {
    const profiles = new Map(state.instances.map(profile => [profile.id, profile]));
    for (const tab of $('#session-tabs').querySelectorAll('.session-tab')) {
      const profile = profiles.get(tab.dataset.profile);
      if (!profile) continue;
      const status = replies.indicator(profile, tab.dataset.tabSession, profile.id === state.selected && tab.dataset.tabSession === profile.sessionId);
      const dot = tab.querySelector('.tab-dot');
      if (dot.dataset.state === status) continue;
      dot.dataset.state = status;
      dot.title = status === 'running' ? '正在回复' : status === 'unread' ? '有新回复' : '';
    }
  }
  function tabOrder() { try { const value = JSON.parse(browserPreference('tab-order', '[]')); return Array.isArray(value) ? value : []; } catch { return []; } }
  const saveTabOrder = keys => rememberBrowserPreference('tab-order', JSON.stringify(keys));
  function renderSessionTabs() {
    const box = $('#session-tabs');
    if (box.querySelector('input')) { box._html = null; return; } // rename in progress; force a rebuild afterwards
    const order = tabOrder(), rank = new Map(order.map((key, i) => [key, i]));
    const groups = new Map();
    for (const profile of state.instances) {
      if (profile.archived) continue;
      for (const session of profile.conversations || []) {
        const nativeKey = tabKey(profile.id, session.sessionId);
        const key = session.handoffGroup ? `handoff:${session.handoffGroup}` : nativeKey;
        const group = groups.get(key) || { rank: order.length };
        group.rank = Math.min(group.rank, rank.get(key) ?? order.length, rank.get(nativeKey) ?? order.length);
        groups.set(key, group);
        const active = profile.id === state.selected && session.sessionId === profile.sessionId;
        // A late handoff result must not remove the tab the user navigated back to.
        if (session.handoffBackground && !active) continue;
        // Older conversations have no foreground marker. Keep a single representative.
        const priority = Number(active) * 2 + Number(session.handoffBackground === false);
        const lastActivity = session.lastActivityAt || '';
        if (!group.tab || priority > group.priority || (priority === group.priority && lastActivity > group.lastActivity)) {
          Object.assign(group, { tab: { profile, session, key }, priority, lastActivity });
        }
      }
    }
    const tabs = [...groups.values()].filter(group => group.tab).sort((a, b) => a.rank - b.rank);
    const html = tabs.map(({ tab: { profile, session, key } }) => {
      const active = profile.id === state.selected && session.sessionId === profile.sessionId;
      const name = esc(session.title || '会话');
      return `<div class="session-tab ${active ? 'active' : ''}" role="tab" data-key="${esc(key)}" aria-selected="${active}" data-profile="${esc(profile.id)}" data-tab-session="${esc(session.sessionId)}" title="${name} · ${esc(profile.name)}"><span class="tab-dot"></span><span class="tab-label">${name}</span><button class="tab-close" type="button" data-close-session="${esc(session.sessionId)}" aria-label="关闭会话"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#x"></use></svg></button></div>`;
    }).join('');
    if (box._html === html) { renderReplyDots(); return; }
    closeMenu();
    box._html = html; box.innerHTML = html;
    renderReplyDots();
    box.querySelectorAll('.session-tab').forEach(tab => {
      tab.onclick = event => {
        if (event.target.closest('.tab-close')) return;
        if (tab.classList.contains('active')) return;
        openSessionTab(tab.dataset.profile, tab.dataset.tabSession);
      };
      tab.querySelector('.tab-close').onclick = event => { event.stopPropagation(); void archiveSessionTab(tab.dataset.profile, tab.dataset.tabSession); };
      tab.onauxclick = event => { if (event.button === 1) { event.preventDefault(); void archiveSessionTab(tab.dataset.profile, tab.dataset.tabSession); } };
    });
    bindOverflow(box);
    box.querySelector('.session-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updateOverflow(box);
  }
  // Overflowing strips: wheel scrolls sideways, edges fade only where tabs are hidden, and a menu lists every tab.
  function updateOverflow(box) {
    const max = box.scrollWidth - box.clientWidth;
    box.dataset.overflowStart = String(box.scrollLeft > 1);
    box.dataset.overflowEnd = String(box.scrollLeft < max - 1);
    $('#session-tab-list')?.classList.toggle('hidden', max <= 1);
  }
  function closeMenu() { $('#session-tab-menu')?.classList.add('hidden'); $('#session-tab-list')?.setAttribute('aria-expanded', 'false'); }
  function bindOverflow(box) {
    if (box._overflowBound) return;
    box._overflowBound = true;
    box.addEventListener('wheel', event => {
      if (box.scrollWidth <= box.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault(); box.scrollLeft += event.deltaY;
    }, { passive: false });
    box.addEventListener('scroll', () => updateOverflow(box), { passive: true });
    new ResizeObserver(() => updateOverflow(box)).observe(box);
    const button = $('#session-tab-list'), menu = $('#session-tab-menu');
    if (!button || !menu) return;
    button.onclick = event => {
      event.stopPropagation();
      if (!menu.classList.contains('hidden')) return closeMenu();
      const view = box.getBoundingClientRect(), fade = 28;
      const hiddenTabs = [...box.querySelectorAll('.session-tab')].filter(tab => { const r = tab.getBoundingClientRect(); return r.left < view.left + (box.scrollLeft > 1 ? fade : 0) - 1 || r.right > view.right - (box.scrollLeft < box.scrollWidth - box.clientWidth - 1 ? fade : 0) + 1; });
      menu.innerHTML = hiddenTabs.map(tab => `<button type="button" role="menuitem" class="${tab.classList.contains('active') ? 'active' : ''}" data-profile="${esc(tab.dataset.profile)}" data-session="${esc(tab.dataset.tabSession)}"><span>${esc(tab.querySelector('.tab-label')?.textContent || '会话')}</span></button>`).join('');
      menu.style.left = `${Math.max(0, button.offsetLeft + button.offsetWidth - 220)}px`;
      menu.classList.remove('hidden'); button.setAttribute('aria-expanded', 'true');
      menu.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    };
    menu.onclick = event => {
      const item = event.target.closest('button[data-session]');
      if (!item) return;
      closeMenu();
      if (!item.classList.contains('active')) openSessionTab(item.dataset.profile, item.dataset.session);
    };
    document.addEventListener('click', event => { if (!event.target.closest('#session-tab-menu')) closeMenu(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });
  }
  function openSessionTab(profileId, sessionId) {
    if (profileId !== state.selected) {
      if (switchLinkedTab?.(profileId, sessionId)) return;
      const target = state.instances.find(x => x.id === profileId);
      if (!target) return;
      target.sessionId = sessionId; // selectInstance loads the profile's current session
      selectInstance(profileId);
      return;
    }
    loadSession(sessionId).catch(e => toast(e));
  }
  return { tabKey, tabOrder, saveTabOrder, renderSessionTabs, openSessionTab, connectTabReplies: replies.connect, forgetTabReply: replies.forget };
}
