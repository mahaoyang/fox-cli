import { antigravityQuotaForModel } from '../../modules/antigravity-usage.js';
import { codexLimits, codexRemaining } from '../../modules/codex-usage.js';
import { storeProfileUsage, usageFor, quotaValues, formatCcrPoints } from '../../modules/profile-quota.js';
import { resetCountdown, billingResetCountdown } from '../../modules/usage.js';
import { loadingRegion } from '../../modules/loading.js';
import { $ } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
// Refresh active Codex/DeepSeek conversations at most once a minute; Kiro reuses the cache.
export function createCredits({ state, selected, currentModel, activityFor, focused, renderList, renderAccountStats, maybeAutoSwitch }) {
  function renderCreditPlaceholder() {
    const provider = selected()?.provider;
    const codex = provider === 'codex';
    $('#credit-usage').disabled = false;
    const cached = creditRefreshes.get(state.selected);
    const button = $('#credit-usage');
    button.dataset.profile = state.selected || '';
    button.dataset.provider = selected()?.provider || 'kiro';
    if (provider === 'antigravity') {
      renderAntigravityCredit(button, usageFor(state.selected), cached?.error);
      return;
    }
    if (cached?.html) button.innerHTML = cached.html;
    else if (codex) renderCodexCredit(button);
    else button.textContent = cached?.text || (selected()?.provider === 'ccr' ? '剩余积分 —' : selected()?.provider === 'deepseek' ? '余额 —' : selected() ? '积分 —' : '—');
    button.title = cached?.title || (codex ? '刷新额度' : selected()?.provider === 'ccr' ? '刷新积分' : selected()?.provider === 'deepseek' ? '刷新余额' : selected() ? '刷新积分' : '选择配置后显示用量');
  }
  const creditRefreshes = new Map();
  function renderCodexCredit(button, windows = []) {
    const slots = windows.length ? windows : [{ windowDurationMins: 300 }, { windowDurationMins: 10080 }];
    renderCreditWindows(button, slots.map(w => ({
      label: w.windowDurationMins === 300 ? '5H' : w.windowDurationMins === 10080 ? '周' : w.windowDurationMins >= 1440 ? Math.floor(w.windowDurationMins / 1440) + '天' : (w.windowDurationMins || '') + '分钟',
      remaining: codexRemaining(w),
      countdown: resetCountdown(w.resetsAt),
    })));
  }
  function renderCreditWindows(button, windows) {
    const parts = windows.map(({ label, remaining, countdown }) => {
      const group = document.createElement('span');
      group.className = 'credit-window';
      for (const [kind, value] of [['label', label], ['percent', remaining], ['countdown', countdown || '—']]) {
        const span = document.createElement('span'); span.className = `credit-${kind}`; span.textContent = value; group.append(span);
      }
      return group;
    });
    button.replaceChildren();
    parts.forEach((part, index) => { if (index) button.append(' · '); button.append(part); });
  }
  function renderAntigravityCredit(button, usage, error) {
    const group = antigravityQuotaForModel(usage, currentModel());
    if (group?.buckets.length) {
      renderCreditWindows(button, group.buckets.map(bucket => ({
        label: ({ '5h': '5H', weekly: '周' })[bucket.window] || bucket.label,
        remaining: bucket.remaining,
        countdown: resetCountdown(bucket.resetsAt / 1000),
      })));
    } else button.textContent = '额度 —';
    button.title = [
      group?.name,
      ...(group?.buckets || []).map(bucket =>
        `${bucket.label}剩余 ${bucket.remaining}${bucket.reset ? `（${bucket.reset} 重置）` : ''}`),
      error || '点击刷新额度',
    ].filter(Boolean).join('\n');
  }
  function applyUsage(item, usage, button, cached) {
      storeProfileUsage(item, usage); renderList(); if (item.id === focused()?.id) renderAccountStats(item); void maybeAutoSwitch(item);
      if (['codex'].includes(usage.provider)) {
        const limits = codexLimits(usage);
        const windows = [limits?.primary, limits?.secondary, limits?.monthly].filter(w => w && Number.isFinite(w.usedPercent));
        if (windows.length || !cached?.html) {
          renderCodexCredit(button, windows);
          button.title = [limits?.planType ? `套餐 ${limits.planType}` : '套餐未知', ...windows.map(w => w.resetsAt ? '重置 ' + new Date(w.resetsAt * 1000).toLocaleString('zh-CN') : ''), '点击刷新'].filter(Boolean).join('\n');
        }
        return;
      }
      if (usage.provider === 'antigravity') return;
      if (usage.provider === 'ccr') {
        button.textContent = `剩余积分 ${quotaValues('ccr', usage).bottom}`;
        button.title = `Key 已消费 ${formatCcrPoints(usage.used_micros)} 积分 · 点击刷新`;
        return;
      }
      if (usage.provider === 'deepseek') {
        const balances = usage.balance_infos || [];
        button.textContent = balances.length ? balances.map(b => `余额 ${b.currency} ${b.total_balance}`).join(' · ') : '余额 —';
        button.title = [...balances.map(b => `${b.currency}：充值余额 ${b.topped_up_balance}，赠送余额 ${b.granted_balance}`), '点击刷新'].join('\n');
        return;
      }
      const credit = usage.usageBreakdowns?.find(x => x.resourceType === 'CREDIT');
      const valid = credit && Number.isFinite(credit.limit) && Number.isFinite(credit.used);
      if ((!credit || (credit.hasLimit !== false && !valid)) && cached?.html) return;
      button.textContent = !credit ? '积分 —' : credit.hasLimit === false ? '积分 ∞' : valid ? `${usage.bonusCredits?.length || usage.addOnCredits?.length ? '套餐余量' : '剩余积分'} ${Math.max(0, credit.limit - credit.used).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}` : '积分 —';
      const countdown = billingResetCountdown(usage.billingCycleReset);
      if (countdown) button.append(` · ${countdown}`);
      button.title = [usage.planName, valid ? `已用 ${credit.used} / ${credit.limit}` : '', usage.billingCycleReset ? `重置 ${usage.billingCycleReset}` : '', ...(usage.bonusCredits || []).map(x => `奖励积分：${JSON.stringify(x)}`), ...(usage.addOnCredits || []).map(x => `加购积分：${JSON.stringify(x)}`), '点击刷新'].filter(Boolean).join('\n');
  }
  function acceptUsage(item, usage) {
    if (item.provider !== 'codex' || !usage?.rateLimits) return;
    const previous = usageFor(item.id);
    const oldLimits = previous?.rateLimits;
    const incoming = usage.rateLimits;
    usage = { ...previous, ...usage, rateLimits: { ...oldLimits, ...incoming } };
    const cached = creditRefreshes.get(item.id);
    const button = document.createElement('button');
    if (cached?.html) button.innerHTML = cached.html;
    applyUsage(item, { ...usage, provider: 'codex' }, button, cached);
    const next = { ...cached, html: button.innerHTML, text: button.textContent, title: button.title };
    creditRefreshes.set(item.id, next);
    if (state.selected === item.id) { $('#credit-usage').innerHTML = next.html; $('#credit-usage').title = next.title; }
  }
  async function refreshCredits(force = false, item = selected(), silent = false, afterTurn = false) {
    if (!item || item.status !== 'running') return;
    if (!force) {
      if (state.selected === item.id) renderCreditPlaceholder();
      const cached = creditRefreshes.get(item.id);
      if (!['ccr', 'antigravity'].includes(item.provider) || cached?.pending || Date.now() - (cached?.checkedAt || 0) < 60000) return;
    }
    const id = item.id;
    const button = document.createElement('button');
    const cached = creditRefreshes.get(id);
    if (cached?.html) { button.innerHTML = cached.html; button.title = cached.title; }
    if (cached?.pending) {
      if (afterTurn) cached.refreshAfterTurn = true;
      if (state.selected === id && item.provider !== 'antigravity' && cached.html) { $('#credit-usage').innerHTML = cached.html; $('#credit-usage').title = cached.title; }
      return;
    }
    const refresh = { ...cached, pending: true, refreshAfterTurn: false, checkedAt: Date.now(), error: '' };
    creditRefreshes.set(id, refresh);
    let failed = false;
    const done = loadingRegion(button);
    try {
      const { usage } = await api(`/api/instances/${id}/usage`, 'POST', {}, { retry: false });
      if (creditRefreshes.get(id) === refresh) applyUsage(item, usage, button, cached);
    } catch (e) {
      if (silent) { failed = true; return; }
      button.title = e.message + ' · 点击重试';
      if (item.provider === 'antigravity') refresh.error = button.title;
    }
    finally {
      done();
      refresh.pending = false;
      if (refresh.refreshAfterTurn) queueMicrotask(() => refreshCredits(true, item, true));
      if (failed) return;
      if (creditRefreshes.get(id) !== refresh) { creditRefreshes.get(id).pending = false; return; }
      refresh.text = button.textContent; refresh.html = button.innerHTML; refresh.title = button.title;
      document.querySelectorAll('#instance-list .profile-refresh').forEach(control => {
        if (control.dataset.id === id) control.title = refresh.title || '查询额度';
      });
      if (state.selected === id) {
        if (item.provider === 'antigravity') renderCreditPlaceholder();
        else { $('#credit-usage').innerHTML = refresh.html; $('#credit-usage').title = refresh.title; }
      }
    }
  }
  setInterval(() => {
    const item = selected();
    if (!item?.sessionId || item.status !== 'running' || !['codex', 'ccr', 'deepseek'].includes(item.provider)) return;
    const now = Date.now(), activity = activityFor(`${item.id}:${item.sessionId}`);
    if (activity.replyPending) activity.lastDialogueAt = now;
    if (!activity.lastDialogueAt || now - activity.lastDialogueAt >= 60000) return;
    const cached = creditRefreshes.get(item.id);
    if (cached?.pending || now - (cached?.checkedAt || 0) < 60000) return;
    void refreshCredits(true, item, true);
  }, 5000)?.unref?.();
  $('#credit-usage').onclick = () => refreshCredits(true);
  return { renderCreditPlaceholder, refreshCredits, acceptUsage };
}
