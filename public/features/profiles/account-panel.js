import { exhausted, usable } from '../navigation/account-pool.js';
import { profileRow } from '../navigation/profile-row.js';
import { $, esc, icon, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';

function quotaRow(cells, name) {
  if (!cells.length) return '';
  const items = cells.map(({ label, value, countdown, resetTime }) => {
    const reset = countdown ? `<span class="account-countdown" title="${esc(resetTime)} 重置">${icon('clock')}${esc(countdown)}后重置</span>` : '';
    return `<span class="account-stat">${esc(label)} <span class="account-stat-value">${esc(value || '—')}</span>${reset}</span>`;
  });
  return `<small class="account-quota-row">${name ? `<span class="account-stat-value">${esc(name)}</span>` : ''}${items.join('')}</small>`;
}

// Settings > Accounts: the account list, the selected account's header and summary, and in-place renaming.
export function createAccountPanel({ accountUsage, state, focused, focusAccount, accountScope, refreshProxyExit, renderAccountStatus, refreshCredits, render }) {
  function renderList() {
    const list = $('#instance-list');
    if (list.querySelector('.sortable-chosen')) return;
    let rank = 0; // paused-proxy and archived accounts are outside the pool
    list.innerHTML = state.instances.map(item => profileRow(item, item.id === focused()?.id, { rank: usable(item) ? ++rank : 0, exhausted: exhausted(item, accountUsage?.read(item.id)), usage: accountUsage?.row(item), refreshUsage: !!accountUsage })).join('');
    document.querySelectorAll('#instance-list .profile-select').forEach(b => b.onclick = () => focusAccount(b.dataset.id));
    document.querySelectorAll('#instance-list .profile-refresh').forEach(button => button.onclick = async () => {
      const item = state.instances.find(row => row.id === button.dataset.id);
      button.disabled = true;
      try { await refreshCredits(true, item); }
      finally { if (button.isConnected) button.disabled = item?.status !== 'running'; }
    });
  }
  function renderAccountDirectory() {
    const item = focused();
    const entry = item?.conversations?.find(row => row.sessionId === item.sessionId);
    $('#cwd-label').textContent = entry?.cwd || item?.cwd || '—';
    $('#open-session-directory').disabled = !item?.sessionId;
  }
  function renderAccount() {
    const item = focused();
    $('#account-main').classList.toggle('hidden', !item); $('#account-empty').classList.toggle('hidden', !!item);
    if (!item) return renderAccountStatus();
    if (!$('#instance-title').querySelector('input')) $('#instance-title').textContent = item.name;
    renderAccountDirectory();
    $('#proxy-summary').textContent = item.proxyConfigured ? `${item.proxyType} · ${item.proxyEnabled ? '自动连接' : '已暂停 · 禁止直连'}` : '直连';
    refreshProxyExit(item); renderAccountStatus(); renderAccountStats(item);
  }
  let lastStats;
  function renderAccountStats(item = focused()) {
    const box = $('#account-stats'); if (!box || !item) return;
    const { cells, groups } = accountUsage?.summary(item) ?? { cells: [], groups: [] };
    const pool = state.instances.filter(usable);
    const rank = usable(item) ? pool.findIndex(p => p.id === item.id) + 1 : 0;
    const open = (item.conversations || []).filter(c => !c.archivedAt).length;
    const html = `<div class="account-stats-head"><b>账号概况</b><small>池顺位 <span class="account-stat-value">${rank ? `#${rank}` : '—'}</span> · 打开的会话 <span class="account-stat-value">${open}</span></small></div>` +
      quotaRow(cells) + groups.map(group => quotaRow(group.cells, group.name)).join('');
    if (html !== lastStats) box.innerHTML = lastStats = html;
  }
  function beginInstanceRename() {
    const item = focused(), heading = $('#instance-title');
    if (!item || heading.querySelector('input')) return;
    const current = accountScope.capture();
    heading.classList.add('is-renaming');
    const input = document.createElement('input');
    input.className = 'instance-title-input'; input.type = 'text'; input.maxLength = 48;
    input.value = item.name; input.setAttribute('aria-label', '配置名称');
    heading.replaceChildren(input); input.focus(); input.select();
    let finished = false;
    const finish = async save => {
      if (finished) return;
      finished = true;
      heading.classList.remove('is-renaming');
      const name = input.value.trim();
      if (!save || !name || name === item.name) { render(); return; }
      if (heading.contains(input)) heading.textContent = item.name;
      try {
        const result = await api(`/api/instances/${item.id}`, 'PATCH', { name });
        const row = state.instances.find(profile => profile.id === item.id);
        if (row) row.name = result.instance.name;
        if (current()) render();
        else renderList();
      } catch (error) { if (current()) { render(); toast(error); } }
    };
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); void finish(true); }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); void finish(false); }
    });
    input.addEventListener('blur', () => void finish(true));
  }
  $('#instance-title').title = '双击改名';
  $('#instance-title').addEventListener('dblclick', beginInstanceRename);
  return { renderList, renderAccount, renderAccountDirectory, renderAccountStats };
}
