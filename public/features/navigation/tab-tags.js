import { $, esc, icon, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { tabKey } from './tab-layout.js';

export function createTabTags({ tabLayout, renderSessionTabs, filterTabs }) {
  const trigger = $('#session-tag-filter');
  const panel = document.createElement('section');
  panel.className = 'tag-panel';
  panel.popover = 'auto';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '会话标签');
  document.body.append(panel);
  const selection = new Set();
  let revision = -1, catalog = new Map(), assignments = new Map();
  let anchor, target, mode, editing, generation = 0;
  const visible = () => panel.matches(':popover-open');
  const ids = (profile, session) => assignments.get(tabKey(profile.id, session.sessionId)) ?? session.tagIds ?? [];
  const names = (profile, session) => ids(profile, session).map(id => catalog.get(id)?.name).filter(Boolean);
  function matches({ profile, session }) {
    if (!selection.size) return true;
    const values = ids(profile, session);
    return values.length ? values.some(id => selection.has(id)) : selection.has('');
  }
  function renderLabel(node, labels) {
    const box = node.querySelector('.tab-tags');
    box.replaceChildren();
    if (!labels.length) return;
    const first = document.createElement('span');
    first.textContent = labels[0];
    box.append(first);
    if (labels.length > 1) box.append(' +' + (labels.length - 1));
  }
  function updateTrigger() {
    trigger.classList.toggle('filtered', !!selection.size);
    trigger.querySelector('span').textContent = selection.size || '';
    trigger.title = selection.size ? '筛选 · ' + [...selection].map(id => catalog.get(id)?.name ?? '无标签').join('、') : '筛选标签';
  }
  function clear() { selection.clear(); updateTrigger(); }
  function receive(state) {
    if (state.revision < revision) return;
    revision = state.revision;
    catalog = new Map(state.tags.map(tag => [tag.id, tag]));
    assignments = new Map(state.assignments.map(row => [tabKey(row.profileId, row.sessionId), row.tagIds]));
    if (state.merged && selection.delete(state.merged.from)) selection.add(state.merged.to);
    for (const id of selection) if (id && !catalog.has(id)) selection.delete(id);
    updateTrigger();
    renderSessionTabs();
    filterTabs();
    if (visible() && !editing) renderRows();
  }
  function position() {
    if (!anchor?.isConnected) return panel.hidePopover();
    const rect = anchor.getBoundingClientRect();
    const x = rect.right + 8;
    const y = rect.top;
    panel.style.left = Math.max(8, Math.min(x, innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(y, innerHeight - panel.offsetHeight - 8)) + 'px';
  }
  new ResizeObserver(() => { if (visible()) position(); }).observe(panel);
  window.addEventListener('resize', () => panel.hidePopover());
  panel.addEventListener('toggle', () => trigger.setAttribute('aria-expanded', String(visible() && !target)));
  panel.onkeydown = event => {
    if (event.key === 'Escape') { event.stopPropagation(); panel.hidePopover(); anchor?.focus(); }
  };
  async function save(input, done) {
    const view = generation;
    try {
      const state = await api('/api/session-tags', 'POST', input);
      receive(state);
      if (view === generation && visible()) done?.();
    } catch (error) {
      toast(error);
      if (view === generation && visible()) {
        if (error.status === 409) void api('/api/session-tags').then(receive).catch(toast);
        if (editing) show('manage');
        else renderRows();
      }
    }
  }
  function renderRows() {
    const box = panel.querySelector('.tag-rows');
    const focus = box.contains(document.activeElement) ? document.activeElement.dataset.id : undefined;
    const selected = target && assignments.get(tabKey(target.profileId, target.sessionId));
    const counts = new Map();
    const tabs = tabLayout.list();
    for (const { profile, session } of tabs) {
      const list = ids(profile, session);
      for (const id of list.length ? list : ['']) counts.set(id, (counts.get(id) || 0) + 1);
    }
    const rows = [...catalog.values()];
    if (mode === 'filter') rows.push({ id: '', name: '无标签' });
    box.innerHTML = rows.map(({ id, name, count }) => {
      const label = '<span>' + esc(name) + '</span><small>' + (mode === 'manage' ? count : counts.get(id) || 0) + '</small>';
      if (mode === 'manage') return '<button data-id="' + esc(id) + '">' + label + icon('pencil') + '</button>';
      const checked = mode === 'filter' ? selection.has(id) : selected?.includes(id);
      return '<label>' + label + '<input role="switch" type="checkbox" aria-label="' + esc(name) + '" data-id="' + esc(id) + '"' + (checked ? ' checked' : '') + '></label>';
    }).join('');
    for (const control of box.querySelectorAll('[data-id]')) {
      const id = control.dataset.id;
      if (focus === id) control.focus({ preventScroll: true });
      if (mode === 'manage') control.onclick = () => edit(catalog.get(id));
      else control.onchange = () => {
        if (mode === 'filter') {
          if (control.checked) selection.add(id); else selection.delete(id);
          updateTrigger();
          filterTabs();
          $('#session-tabs').scrollTop = 0;
        } else {
          control.disabled = true;
          void save({ ...target, action: control.checked ? 'tagAdd' : 'tagRemove', tagId: id });
        }
      };
    }
  }
  function show(next) {
    generation++;
    mode = next;
    editing = false;
    const filter = mode === 'filter', manage = mode === 'manage';
    const title = filter ? '匹配任一标签' : manage ? '管理标签' : anchor.querySelector('.tab-label').textContent;
    panel.innerHTML = '<header><strong>' + esc(title) + '</strong><button class="tag-back">' +
      (filter ? '清除筛选' : manage ? '返回' : '完成') + '</button></header>' +
      (filter ? '' : '<form><input maxlength="32" placeholder="新标签名称" aria-label="新标签名称" required><button>' + (manage ? '新建' : '新建并添加') + '</button></form>') +
      '<div class="tag-rows"></div>' + (manage ? '<small>数量含归档会话 · 选择标签可改名、合并或删除</small>' : '<button class="tag-manage">管理标签</button>');
    panel.querySelector('.tag-back').onclick = () => {
      if (filter) { clear(); filterTabs(); renderRows(); }
      else if (manage) show(target ? 'assign' : 'filter');
      else panel.hidePopover();
    };
    const form = panel.querySelector('form');
    if (form) form.onsubmit = event => {
      event.preventDefault();
      const input = form.querySelector('input'), text = input.value;
      void save({ action: 'tagCreate', text, ...(!manage && target) }, () => { if (input.value === text) input.value = ''; });
    };
    if (!manage) panel.querySelector('.tag-manage').onclick = () => show('manage');
    renderRows();
  }
  function edit(tag) {
    generation++;
    editing = true;
    const base = { tagId: tag.id, revision };
    const others = [...catalog.values()].filter(value => value !== tag);
    panel.innerHTML = '<header><strong>' + esc(tag.name) + '</strong><button>返回</button></header>' +
      '<form><input aria-label="标签名称" maxlength="32" required value="' + esc(tag.name) + '"><button>改名</button></form>' +
      (others.length ? '<button class="tag-merge">合并到…</button>' : '') +
      '<button class="tag-delete">删除标签</button><footer></footer>';
    const back = () => show('manage');
    panel.querySelector('header button').onclick = back;
    panel.querySelector('form').onsubmit = event => {
      event.preventDefault();
      void save({ ...base, action: 'tagRename', text: panel.querySelector('input').value }, back);
    };
    const confirm = (message, change) => {
      const box = panel.querySelector('footer');
      box.innerHTML = '<p>' + esc(message) + '（涉及 ' + tag.count + ' 个会话，含归档）。保留会话和聊天记录。</p><button>确认' + (change.targetId ? '合并' : '删除') + '</button>';
      box.querySelector('button').onclick = () => void save({ ...base, ...change }, back);
    };
    panel.querySelector('.tag-delete').onclick = () => confirm('移除标签「' + tag.name + '」', { action: 'tagDelete' });
    if (others.length) panel.querySelector('.tag-merge').onclick = () => {
      const box = panel.querySelector('footer');
      box.innerHTML = '<small>选择保留的标签</small><div class="tag-rows"></div>';
      for (const other of others) {
        const button = document.createElement('button');
        button.textContent = other.name;
        button.onclick = () => confirm('将「' + tag.name + '」合入「' + other.name + '」并去重', { action: 'tagMerge', targetId: other.id });
        box.lastElementChild.append(button);
      }
    };
  }
  function open(tab) {
    anchor = tab || trigger;
    target = tab && { profileId: tab.dataset.profile, sessionId: tab.dataset.tabSession };
    show(tab ? 'assign' : 'filter');
    panel.showPopover();
    position();
    if (revision < 0 || (target && !assignments.has(tabKey(target.profileId, target.sessionId)))) void api('/api/session-tags').then(receive).catch(toast);
  }
  // A second click on the trigger should light-dismiss the native popover.
  let dismiss = false;
  trigger.onpointerdown = () => { dismiss = visible() && !target; };
  trigger.onclick = event => {
    if (!event.detail && visible()) panel.hidePopover();
    else if (!event.detail || !dismiss) open();
    dismiss = false;
  };
  return { names, matches, clear, open, renderLabel, receive, active: () => selection.size > 0 };
}
