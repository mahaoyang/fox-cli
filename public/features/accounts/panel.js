import { antigravityQuotaGroups } from '../../modules/antigravity-usage.js';
import { exhausted, usable } from '../../modules/account-pool.js';
import { profileRow } from '../../modules/navigation-view.js';
import { usageFor, quotaValues } from '../../modules/profile-quota.js';
import { $, esc, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
// Settings > Accounts: the account list, the selected account's header and summary, and in-place renaming.
export function createAccountPanel({ state, focused, focusAccount, accountScope, refreshProxyExit, renderAccountStatus, refreshCredits, render }) {
  function renderList() {
    const list = $('#instance-list');
    if (list.querySelector('.sortable-chosen')) return;
    let rank = 0; // paused-proxy and archived accounts are outside the pool
    list.innerHTML = state.instances.map(item => profileRow(item, item.id === focused()?.id, { rank: usable(item) ? ++rank : 0, exhausted: exhausted(item, usageFor(item.id)) })).join('');
    document.querySelectorAll('#instance-list .profile-select').forEach(b => b.onclick = () => focusAccount(b.dataset.id));
    document.querySelectorAll('#instance-list .profile-refresh').forEach(button => button.onclick = async () => {
      const item = state.instances.find(row => row.id === button.dataset.id);
      button.disabled = true;
      try { await refreshCredits(true, item); }
      finally { if (button.isConnected) button.disabled = item?.status !== 'running'; }
    });
  }
  function renderAccount() {
    const item = focused();
    $('#account-main').classList.toggle('hidden', !item); $('#account-empty').classList.toggle('hidden', !!item);
    if (!item) return renderAccountStatus();
    if (!$('#instance-title').querySelector('input')) $('#instance-title').textContent = item.name;
    $('#cwd-label').textContent = item.conversations?.find(c => c.sessionId === item.sessionId)?.cwd || item.cwd;
    $('#proxy-summary').textContent = item.proxyConfigured ? `${item.proxyType} · ${item.proxyEnabled ? '自动连接' : '已暂停 · 禁止直连'}` : '直连';
    refreshProxyExit(item); renderAccountStatus(); renderAccountStats(item);
  }
  function renderAccountStats(item = focused()) {
    const box = $('#account-stats'); if (!box || !item) return;
    const usage = usageFor(item.id);
    const quota = quotaValues(item.provider, usage);
    const groups = item.provider === 'antigravity' ? antigravityQuotaGroups(usage) : [];
    const cells = [];
    if (item.provider === 'codex') cells.push(['5 小时剩余', quota.top], ['每周剩余', quota.bottom]);
    else if (item.provider === 'antigravity') {
      if (!groups.length) cells.push(['额度', '—']);
    } else cells.push([item.provider === 'deepseek' ? '可用余额' : '剩余积分', quota.bottom]);
    const pool = state.instances.filter(usable);
    const rank = usable(item) ? pool.findIndex(p => p.id === item.id) + 1 : 0;
    const open = (item.conversations || []).filter(c => !c.archivedAt).length;
    cells.push(['池顺位', rank ? `#${rank}` : '—'], ['打开的会话', String(open)]);
    box.innerHTML = `<b>账号概况</b><small>${cells.map(([label, value]) => `${esc(label)} <span class="account-stat-value">${esc(value || '—')}</span>`).join(' · ')}</small>` +
      groups.map(group => `<small>${esc(group.name)} · ${group.buckets.map(bucket =>
        `${esc(bucket.label)}已用 <span class="account-stat-value">${esc(bucket.used)}</span>${bucket.reset ? `（${esc(bucket.reset)} 重置）` : ''}`).join(' · ')}</small>`).join('');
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
  return { renderList, renderAccount, renderAccountStats };
}
