import { codexLimits, codexRemaining } from '../../modules/codex-usage.js';
import { storeProfileUsage } from '../../modules/profile-quota.js';
import { resetCountdown, billingResetCountdown } from '../../modules/usage.js';
import { loadingRegion } from '../../modules/loading.js';
import { $ } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
// Per-account credit / rate-limit readout in the composer footer, cached and refreshed every five minutes.
export function createCredits({ state, selected, focused, renderList, renderAccountStats, maybeAutoSwitch }) {
  function renderCreditPlaceholder() {
    const codex = selected()?.provider === 'codex';
    const cached = creditRefreshes.get(state.selected);
    const button = $('#credit-usage');
    button.dataset.profile = state.selected || '';
    button.dataset.provider = codex ? 'codex' : 'kiro';
    if (cached?.html) button.innerHTML = cached.html;
    else if (codex) renderCodexCredit(button);
    else button.textContent = cached?.text || (selected() ? '积分 —' : '—');
    $('#credit-usage').title = codex ? '刷新额度' : selected() ? '刷新积分' : '选择配置后显示用量';
  }
  const creditRefreshes = new Map();
  const creditRefreshInterval = 5 * 60 * 1000;
  function renderCodexCredit(button, windows = []) {
    const slots = windows.length ? windows : [{ windowDurationMins: 300 }, { windowDurationMins: 10080 }];
    const parts = slots.map(w => {
      const group = document.createElement('span');
      group.className = 'credit-window';
      const label = w.windowDurationMins === 300 ? '5H' : w.windowDurationMins === 10080 ? '周' : w.windowDurationMins >= 1440 ? Math.floor(w.windowDurationMins / 1440) + '天' : (w.windowDurationMins || '') + '分钟';
      const remaining = codexRemaining(w);
      for (const [kind, value] of [['label', label], ['percent', remaining], ['countdown', resetCountdown(w.resetsAt) || '—']]) {
        const span = document.createElement('span'); span.className = `credit-${kind}`; span.textContent = value; group.append(span);
      }
      return group;
    });
    button.replaceChildren();
    parts.forEach((part, index) => { if (index) button.append(' · '); button.append(part); });
  }
  async function refreshCredits(force = false, item = selected()) {
    if (!item || item.status !== 'running') return;
    const id = item.id;
    const button = document.createElement('button');
    const cached = creditRefreshes.get(id);
    if (cached?.html) { button.innerHTML = cached.html; button.title = cached.title; }
    if (cached?.pending || (!force && cached && Date.now() - cached.checkedAt < creditRefreshInterval)) {
      if (state.selected === id && cached.html) { $('#credit-usage').innerHTML = cached.html; $('#credit-usage').title = cached.title; }
      return;
    }
    const refresh = { ...cached, pending: true, checkedAt: Date.now() };
    creditRefreshes.set(id, refresh);
    const done = loadingRegion(button);
    try {
      const { usage } = await api(`/api/instances/${id}/usage`, 'POST', {});
      storeProfileUsage(item, usage); renderList(); if (item.id === focused()?.id) renderAccountStats(item); void maybeAutoSwitch(item);
      if (usage.provider === 'codex') {
        const limits = codexLimits(usage);
        const windows = [limits?.primary, limits?.secondary].filter(w => w && Number.isFinite(w.usedPercent));
        if (windows.length || !cached?.html) {
          renderCodexCredit(button, windows);
          button.title = [limits?.planType ? `套餐 ${limits.planType}` : '套餐未知', ...windows.map(w => w.resetsAt ? '重置 ' + new Date(w.resetsAt * 1000).toLocaleString('zh-CN') : ''), '点击刷新'].filter(Boolean).join('\n');
        }
        return;
      }
      const credit = usage.usageBreakdowns?.find(x => x.resourceType === 'CREDIT');
      const valid = credit && Number.isFinite(credit.limit) && Number.isFinite(credit.used);
      if ((!credit || (credit.hasLimit !== false && !valid)) && cached?.html) return;
      button.textContent = !credit ? '积分 —' : credit.hasLimit === false ? '积分 ∞' : valid ? `${usage.bonusCredits?.length || usage.addOnCredits?.length ? '套餐余量' : '剩余积分'} ${Math.max(0, credit.limit - credit.used).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}` : '积分 —';
      const countdown = billingResetCountdown(usage.billingCycleReset);
      if (countdown) button.append(` · ${countdown}`);
      button.title = [usage.planName, valid ? `已用 ${credit.used} / ${credit.limit}` : '', usage.billingCycleReset ? `重置 ${usage.billingCycleReset}` : '', ...(usage.bonusCredits || []).map(x => `奖励积分：${JSON.stringify(x)}`), ...(usage.addOnCredits || []).map(x => `加购积分：${JSON.stringify(x)}`), '点击刷新'].filter(Boolean).join('\n');
    } catch (e) { if (state.selected === id) button.title = e.message + ' · 点击重试'; }
    finally {
      done();
      refresh.pending = false;
      refresh.text = button.textContent; refresh.html = button.innerHTML; refresh.title = button.title;
      if (state.selected === id) {
        $('#credit-usage').innerHTML = refresh.html; $('#credit-usage').title = refresh.title;
      }
    }
  }
  $('#credit-usage').onclick = () => refreshCredits(true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { for (const item of state.instances) void refreshCredits(false, item); } });
  setInterval(() => { if (!document.hidden) { for (const item of state.instances) void refreshCredits(false, item); } }, creditRefreshInterval);
  return { renderCreditPlaceholder, refreshCredits };
}
