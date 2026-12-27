import { $, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { createContextMenu } from '../../ui/context-menu.js';
import { bindSortable } from '../../ui/sortable.js';
import { selectionRect, slideSelection } from '../../ui/selection-slide.js';
import { tabKey } from './tab-layout.js';
import { createTabReplies } from './tab-replies.js';
import { createTabTags } from './tab-tags.js';
import { searchTabs } from './tab-search.js';
// Vertical session list left of the splitter: one ordered list across accounts, kept in a browser preference.
// Closing lives only in the context menu, so a stray click can never archive a session.
export function createSessionTabs({ handleExpertAction, state, tabLayout, selectInstance, loadSession, archiveSessionTab, clearSession, switchLinkedTab }) {
  const sortable = bindSortable('#session-tabs', '.session-tab', tabLayout.reorder, { onSettled: renderSessionTabs });
  const tags = createTabTags({ tabLayout, renderSessionTabs, filterTabs });
  const replies = createTabReplies({
    onSessionTags: tags.receive,
    tabKey,
    selectedKey: () => tabKey(state.selected, state.instances.find(profile => profile.id === state.selected)?.sessionId),
    onChange: renderReplyDots,
    onSessionTitles(rows) {
      const titles = new Map(rows.map(row => [tabKey(row.profileId, row.sessionId), row.title]));
      let changed = false;
      for (const profile of state.instances) for (const entry of profile.conversations || []) {
        const title = titles.get(tabKey(profile.id, entry.sessionId));
        if (title === undefined || entry.title === title) continue;
        entry.title = title;
        changed = true;
      }
      if (changed) renderSessionTabs();
    },
    onExpertSession(main) {
      for (const profile of state.instances) for (const row of profile.conversations || []) {
        row.mainBot = profile.id === main?.profileId && row.sessionId === main?.sessionId;
      }
      renderSessionTabs();
    },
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
    tab.innerHTML = '<span class="tab-dot"></span><span class="tab-label"></span><span class="tab-tags" aria-hidden="true"></span>';
    const open = () => { if (!tab.classList.contains('active')) openSessionTab(tab.dataset.profile, tab.dataset.tabSession); };
    tab.onclick = open;
    tab.onkeydown = event => {
      if (event.target !== tab || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault(); open();
    };
    tab.oncontextmenu = event => {
      if (event.target.closest('input')) return;
      event.preventDefault();
      menu.open(tab, event);
    };
    return tab;
  }
  let activeKey;
  // Hidden rows stay in the list, so reordering search results never drops the others.
  const search = $('#session-search');
  // Results show best first through CSS order; the DOM keeps the user's own order, so dragging waits until the search ends.
  function filterTabs() {
    const box = $('#session-tabs'), nodes = new Map([...box.children].map(node => [node.dataset.key, node]));
    const results = searchTabs(search.value, tabLayout.list().filter(tab => nodes.has(tab.key) && tags.matches(tab)).map(({ key, profile, session }) => (
      { key, title: session.title || '会话', hints: [...tags.names(profile, session), profile.name, session.cwd?.split(/[\\/]/).filter(Boolean).at(-1)] })));
    const ranks = new Map(results.map((item, index) => [item.key, index])), searching = Boolean(search.value.trim());
    for (const [key, node] of nodes) {
      node.classList.toggle('hidden', !ranks.has(key));
      node.style.order = searching && ranks.has(key) ? ranks.get(key) : '';
    }
    sortable?.option('disabled', searching || tags.active());
    updateOverflow(box);
    return nodes.get(results[0]?.key);
  }
  search.addEventListener('input', () => { menu.close(); filterTabs(); $('#session-tabs').scrollTop = 0; });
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
    const previous = nodes.get(activeKey);
    const from = tabs.some(tab => tab.active && tab.key !== activeKey) ? selectionRect(previous) : null;
    for (const [key, node] of nodes) {
      if (!keys.has(key)) { node.remove(); changed = true; }
    }
    for (const [index, { key, profile, session, active }] of tabs.entries()) {
      const node = nodes.get(key) || createTab(key);
      node.dataset.mainBot = String(!!session.mainBot);
      const labels = tags.names(profile, session);
      const name = session.title || '会话', title = `${session.mainBot ? '主 Bot · ' : ''}${name}${labels.length ? ' · ' + labels.join('、') : ''} · ${profile.name}\n右键可重命名、打开目录、清空、关闭`;
      if (node.dataset.profile !== profile.id || node.dataset.tabSession !== session.sessionId ||
          node.title !== title || node.classList.contains('active') !== active) {
        node.dataset.profile = profile.id;
        node.dataset.tabSession = session.sessionId;
        node.title = title;
        if (session.mainBot) node.setAttribute('aria-label', '主 Bot · ' + name);
        else node.removeAttribute('aria-label');
        node.classList.toggle('active', active);
        node.setAttribute('aria-selected', String(active));
        node.querySelector('.tab-label').textContent = name;
        tags.renderLabel(node, labels);
        changed = true;
      }
      if (box.children[index] !== node) { box.insertBefore(node, box.children[index] || null); changed = true; }
      if (active) activeTab = node;
    }
    renderReplyDots();
    if (!changed) return;
    // Background refreshes keep an open menu; it goes only with its tab.
    menu.closeIfDetached();
    bindOverflow(box);
    filterTabs();
    if (activeTab && activeTab.dataset.key !== activeKey) {
      // A session opened from elsewhere, such as a new one, must not stay hidden by an old search.
      if (activeTab.classList.contains('hidden')) {
        if (!tags.matches(tabs.find(tab => tab.active))) tags.clear();
        filterTabs();
        if (activeTab.classList.contains('hidden')) { search.value = ''; filterTabs(); }
      }
      activeTab.scrollIntoView({ block: 'nearest' });
      slideSelection(from, previous, activeTab, box);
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
    box.addEventListener('scroll', () => { menu.close(); updateOverflow(box); }, { passive: true });
    new ResizeObserver(() => updateOverflow(box)).observe(box);
  }
  async function openDirectory(profileId, sessionId) {
    try { await api(`/api/instances/${profileId}/open-directory`, 'POST', { target: 'session', sessionId }); }
    catch (error) { toast(error); }
  }
  const menu = createContextMenu({
    id: 'session-tab-menu',
    entries: [['rename', 'pencil', '重命名'], ['tags', 'tag', '会话标签'], ['description', 'info', '会话说明'], ['main', 'network', '设为主 Bot'], ['experts', 'layers', '专家调度'], ['folder', 'folder', '打开目录'], ['clear', 'eraser', '清空消息'], null, ['close', 'x', '关闭会话']],
    beforeOpen(menu, tab) {
      const main = tab.dataset.mainBot === 'true';
      menu.querySelector('[data-action="main"] span').textContent = main ? '取消主 Bot' : '设为主 Bot';
      menu.querySelector('[data-action="experts"]').classList.toggle('hidden', !main);
    },
    onAction(action, tab) {
      if (action === 'rename') tab.dispatchEvent(new Event('session-rename', { bubbles: true }));
      else if (action === 'tags') tags.open(tab);
      else if (['description', 'main', 'experts'].includes(action)) {
        const { profile, tabSession, mainBot } = tab.dataset;
        handleExpertAction(action, {
          profile, sessionId: tabSession, mainBot: mainBot === 'true', title: tab.querySelector('.tab-label').textContent,
        }).catch(toast);
      }
      else if (action === 'folder') void openDirectory(tab.dataset.profile, tab.dataset.tabSession);
      else if (action === 'clear') void clearSession({ item: state.instances.find(profile => profile.id === tab.dataset.profile), sessionId: tab.dataset.tabSession, confirm: true });
      else if (action === 'close') void archiveSessionTab(tab.dataset.profile, tab.dataset.tabSession);
    },
  });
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
