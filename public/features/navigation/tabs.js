import { $, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { bindSortable } from '../../ui/sortable.js';
import { tabKey } from './tab-layout.js';
import { createTabReplies } from './tab-replies.js';
import { searchTabs } from './tab-search.js';
// Vertical session list left of the splitter: one ordered list across accounts, kept in a browser preference.
// Closing lives only in the context menu, so a stray click can never archive a session.
export function createSessionTabs({ state, tabLayout, selectInstance, loadSession, archiveSessionTab, clearSession, switchLinkedTab }) {
  const sortable = bindSortable('#session-tabs', '.session-tab', tabLayout.reorder, { onSettled: renderSessionTabs });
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
      dot.title = { running: '正在回复', background: '后台任务进行中', unread: '有新回复' }[status] || '';
    }
  }
  function createTab(key) {
    const tab = document.createElement('div');
    tab.className = 'session-tab';
    tab.dataset.key = key;
    tab.setAttribute('role', 'tab');
    tab.tabIndex = 0;
    tab.innerHTML = '<span class="tab-dot"></span><span class="tab-label"></span>';
    const open = () => { if (!tab.classList.contains('active')) openSessionTab(tab.dataset.profile, tab.dataset.tabSession); };
    tab.onclick = open;
    tab.onkeydown = event => {
      if (event.target !== tab || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault(); open();
    };
    tab.oncontextmenu = event => {
      if (event.target.closest('input')) return;
      event.preventDefault();
      openMenu(tab, event);
    };
    return tab;
  }
  let activeKey;
  // Hidden rows stay in the list, so reordering search results never drops the others.
  const search = $('#session-search');
  // Results show best first through CSS order; the DOM keeps the user's own order, so dragging waits until the search ends.
  function filterTabs() {
    const box = $('#session-tabs'), nodes = new Map([...box.children].map(node => [node.dataset.key, node]));
    const results = searchTabs(search.value, tabLayout.list().filter(tab => nodes.has(tab.key)).map(({ key, profile, session }) => (
      { key, title: session.title || '会话', hints: [profile.name, session.cwd?.split(/[\\/]/).filter(Boolean).at(-1)] })));
    const ranks = new Map(results.map((item, index) => [item.key, index])), searching = Boolean(search.value.trim());
    for (const [key, node] of nodes) {
      node.classList.toggle('hidden', !ranks.has(key));
      node.style.order = searching && ranks.has(key) ? ranks.get(key) : '';
    }
    sortable?.option('disabled', searching);
    updateOverflow(box);
    return nodes.get(results[0]?.key);
  }
  search.addEventListener('input', () => { closeMenu(); filterTabs(); $('#session-tabs').scrollTop = 0; });
  search.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && search.value.trim()) {
      const best = filterTabs();
      if (best && !best.classList.contains('active')) openSessionTab(best.dataset.profile, best.dataset.tabSession);
    }
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    if (search.value) { search.value = ''; filterTabs(); } else search.blur();
  });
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
      const name = session.title || '会话', title = `${name} · ${profile.name}\n右键可重命名、打开目录、清空、关闭`;
      if (node.dataset.profile !== profile.id || node.dataset.tabSession !== session.sessionId ||
          node.title !== title || node.classList.contains('active') !== active) {
        node.dataset.profile = profile.id;
        node.dataset.tabSession = session.sessionId;
        node.title = title;
        node.classList.toggle('active', active);
        node.setAttribute('aria-selected', String(active));
        node.querySelector('.tab-label').textContent = name;
        changed = true;
      }
      if (box.children[index] !== node) { box.insertBefore(node, box.children[index] || null); changed = true; }
      if (active) activeTab = node;
    }
    renderReplyDots();
    if (!changed) return;
    // Background refreshes keep an open menu; it goes only with its tab.
    if (menuTab && !menuTab.isConnected) closeMenu();
    bindOverflow(box);
    filterTabs();
    if (activeTab && activeTab.dataset.key !== activeKey) {
      // A session opened from elsewhere, such as a new one, must not stay hidden by an old search.
      if (activeTab.classList.contains('hidden')) { search.value = ''; filterTabs(); }
      activeTab.scrollIntoView({ block: 'nearest' });
    }
    activeKey = activeTab?.dataset.key;
    updateOverflow(box);
  }
  // Edges fade only where tabs are scrolled out of view.
  function updateOverflow(box) {
    box.dataset.overflowStart = String(box.scrollTop > 1);
    box.dataset.overflowEnd = String(box.scrollTop < box.scrollHeight - box.clientHeight - 1);
  }
  function bindOverflow(box) {
    if (box._overflowBound) return;
    box._overflowBound = true;
    box.addEventListener('scroll', () => { closeMenu(); updateOverflow(box); }, { passive: true });
    new ResizeObserver(() => updateOverflow(box)).observe(box);
  }
  async function openDirectory(profileId, sessionId) {
    try { await api(`/api/instances/${profileId}/open-directory`, 'POST', { target: 'session', sessionId }); }
    catch (error) { toast(error); }
  }
  let menu, menuTab;
  function closeMenu() {
    if (!menuTab) return;
    menuTab.classList.remove('is-menu-open');
    menuTab = null;
    menu.classList.add('hidden');
  }
  function openMenu(tab, event) {
    closeMenu();
    if (!menu) {
      menu = document.createElement('div');
      menu.id = 'session-tab-menu'; menu.className = 'tab-menu hidden'; menu.setAttribute('role', 'menu');
      const entry = (action, icon, label) => `<button type="button" role="menuitem" data-action="${action}"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#${icon}"></use></svg><span>${label}</span></button>`;
      menu.innerHTML = entry('rename', 'pencil', '重命名') + entry('folder', 'folder', '打开目录') + entry('clear', 'eraser', '清空消息') + entry('close', 'x', '关闭会话');
      menu.oncontextmenu = event => event.preventDefault();
      menu.onclick = event => {
        const action = event.target.closest('[data-action]')?.dataset.action, tab = menuTab;
        if (!action || !tab) return;
        closeMenu();
        if (action === 'rename') tab.dispatchEvent(new Event('session-rename', { bubbles: true }));
        else if (action === 'folder') void openDirectory(tab.dataset.profile, tab.dataset.tabSession);
        else if (action === 'clear') void clearSession({ item: state.instances.find(profile => profile.id === tab.dataset.profile), sessionId: tab.dataset.tabSession, confirm: true });
        else void archiveSessionTab(tab.dataset.profile, tab.dataset.tabSession);
      };
      document.body.append(menu);
      document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) closeMenu(); }, true);
      document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !menuTab) return;
        const tab = menuTab;
        event.stopPropagation(); closeMenu(); tab.focus();
      }, true);
      window.addEventListener('resize', closeMenu);
      window.addEventListener('blur', closeMenu);
    }
    menuTab = tab;
    tab.classList.add('is-menu-open');
    menu.classList.remove('hidden');
    // The menu key reports no pointer position; anchor to the tab instead.
    const rect = tab.getBoundingClientRect(), pointer = event.button === 2;
    const x = pointer ? event.clientX + 2 : rect.left + 20, y = pointer ? event.clientY + 2 : rect.bottom + 2;
    // Start on a whole device pixel, or fractional scaling blurs the rows and shifts icons against text.
    const snap = value => Math.round(value * devicePixelRatio) / devicePixelRatio;
    menu.style.left = `${snap(Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)))}px`;
    menu.style.top = `${snap(Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)))}px`;
    if (!pointer) menu.querySelector('button').focus();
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
