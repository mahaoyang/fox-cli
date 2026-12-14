import { $, esc, toast } from '../../modules/ui.js';
import { bindSortable } from '../../modules/sortable.js';
import { tabKey } from './tab-layout.js';
import { createTabReplies } from './tab-replies.js';
// Browser-style session tab strip: one ordered list across accounts, kept in a browser preference.
export function createSessionTabs({ state, tabLayout, selectInstance, loadSession, archiveSessionTab, switchLinkedTab }) {
  bindSortable('#session-tabs', '.session-tab', tabLayout.reorder, { handle: null, onSettled: renderSessionTabs });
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
  function createTab(key) {
    const tab = document.createElement('div');
    tab.className = 'session-tab';
    tab.dataset.key = key;
    tab.setAttribute('role', 'tab');
    tab.innerHTML = '<span class="tab-dot"></span><span class="tab-label"></span><button class="tab-close" type="button" aria-label="关闭会话"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#x"></use></svg></button>';
    tab.onclick = event => {
      if (!event.target.closest('.tab-close') && !tab.classList.contains('active')) {
        openSessionTab(tab.dataset.profile, tab.dataset.tabSession);
      }
    };
    const close = event => {
      event.preventDefault(); event.stopPropagation();
      void archiveSessionTab(tab.dataset.profile, tab.dataset.tabSession);
    };
    tab.querySelector('.tab-close').onclick = close;
    tab.onauxclick = event => { if (event.button === 1) close(event); };
    return tab;
  }
  let activeKey;
  function renderSessionTabs() {
    const box = $('#session-tabs');
    const tabs = tabLayout.list();
    if (box.querySelector('.sortable-ghost, input')) return;
    const nodes = new Map([...box.children].map(node => [node.dataset.key, node]));
    const keys = new Set(tabs.map(tab => tab.key));
    let changed = false, activeTab;
    for (const [key, node] of nodes) {
      if (!keys.has(key)) { node.remove(); changed = true; }
    }
    for (const [index, { key, profile, session, active }] of tabs.entries()) {
      const node = nodes.get(key) || createTab(key);
      const name = session.title || '会话', title = `${name} · ${profile.name}`;
      if (node.dataset.profile !== profile.id || node.dataset.tabSession !== session.sessionId ||
          node.title !== title || node.classList.contains('active') !== active) {
        node.dataset.profile = profile.id;
        node.dataset.tabSession = session.sessionId;
        node.title = title;
        node.classList.toggle('active', active);
        node.setAttribute('aria-selected', String(active));
        node.querySelector('.tab-label').textContent = name;
        node.querySelector('.tab-close').dataset.closeSession = session.sessionId;
        changed = true;
      }
      if (box.children[index] !== node) { box.insertBefore(node, box.children[index] || null); changed = true; }
      if (active) activeTab = node;
    }
    renderReplyDots();
    if (!changed) return;
    closeMenu();
    bindOverflow(box);
    if (activeTab && activeTab.dataset.key !== activeKey) {
      activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    activeKey = activeTab?.dataset.key;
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
  return { renderSessionTabs, openSessionTab, connectTabReplies: replies.connect, forgetTabReply: replies.forget };
}
