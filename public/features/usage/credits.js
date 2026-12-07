import { antigravityQuotaForModel, antigravityQuotaGroups } from '../../modules/antigravity-usage.js';
import { codexLimits, codexRemaining } from '../../modules/codex-usage.js';
import { storeProfileUsage, usageFor, quotaValues, profileQuota, formatCcrPoints } from '../../modules/profile-quota.js';
import { resetCountdown, billingResetCountdown } from '../../modules/usage.js';
import { loadingRegion } from '../../modules/loading.js';
import { $ } from '../../modules/ui.js';
import { api } from '../../modules/api.js';
export const accountUsage = {
  read: usageFor,
  row: profileQuota,
  summary(item) {
    const usage = usageFor(item.id);
    const quota = quotaValues(item.provider, usage);
    const groups = item.provider === 'antigravity' ? antigravityQuotaGroups(usage) : [];
    const cells = [];
    if (['codex', 'claude'].includes(item.provider)) cells.push(['5 小时剩余', quota.top], ['每周剩余', quota.bottom]);
    else if (item.provider === 'antigravity') {
      if (!groups.length) cells.push(['额度', '—']);
    } else cells.push([item.provider === 'deepseek' ? '可用余额' : '剩余积分', quota.bottom]);
    return { cells, groups };
  },
};

const CLAUDE_STALE_MS = 15 * 60000;

// Keep usage refreshes out of the prompt path. Kiro reuses the last snapshot.
export function createCredits({ state, selected, currentModel, activityFor, focused, renderList, renderAccountStats, maybeAutoSwitch }) {
  function renderSessionUsage(item, messages) {
    const element = $('#session-credits');
    const visible = item?.provider === 'kiro' && !!item.sessionId;
    element.classList.toggle('hidden', !visible);
    if (!visible) return;
    const counted = messages.filter(message => ['assistant', 'status'].includes(message.role) && !message.historyOnly && Number.isFinite(message.credits));
    const total = counted.reduce((sum, message) => sum + message.credits, 0);
    const estimated = counted.some(message => message.creditsEstimated);
    element.textContent = `已用 ${estimated ? '约 ' : ''}${total.toFixed(2)} 积分`;
    element.title = estimated ? '当前会话累计积分。含中断回复和压缩的估算值，按账户已用积分的变化推算，同账户其他任务同时运行时不估算' : '当前会话累计积分，以 CLI 已上报的用量为准';
  }
  function syncSelectedUsage() {
    if ($('#credit-usage').dataset.profile !== (state.selected || '')) renderCreditPlaceholder();
  }
  function renderCreditPlaceholder() {
    const provider = selected()?.provider;
    const codex = provider === 'codex';
    $('#credit-usage').disabled = false;
    const cached = creditRefreshes.get(state.selected);
    const button = $('#credit-usage');
    button.dataset.profile = state.selected || '';
    button.dataset.provider = selected()?.provider || 'kiro';
    delete button.dataset.stale;
    if (provider === 'antigravity') {
      renderAntigravityCredit(button, usageFor(state.selected), cached?.error);
      return;
    }
    if (provider === 'claude') {
      const usage = usageFor(state.selected);
      renderQuotaWindows(button, claudeWindows(codexLimits(usage)));
      if (cached?.failed) {
        button.dataset.stale = '';
        const at = usage?.fetchedAt ? new Date(usage.fetchedAt).toLocaleString('zh-CN') : '时间未知';
        button.title = `数据更新于 ${at}，本次刷新失败\n${cached.failed}\n点击重试`;
      } else button.title = cached?.title || '刷新额度';
      return;
    }
    if (cached?.html) button.innerHTML = cached.html;
    else if (codex) renderQuotaWindows(button);
    else button.textContent = cached?.text || (selected()?.provider === 'ccr' ? '剩余积分 —' : selected()?.provider === 'deepseek' ? '余额 —' : selected() ? '积分 —' : '—');
    button.title = cached?.title || (codex ? '刷新额度' : selected()?.provider === 'ccr' ? '刷新积分' : selected()?.provider === 'deepseek' ? '刷新余额' : selected() ? '刷新积分' : '选择配置后显示用量');
  }
  const creditRefreshes = new Map();
  const claudeWindows = limits => [limits?.primary || { windowDurationMins: 300 }, limits?.secondary || { windowDurationMins: 10080 }];
  function renderQuotaWindows(button, windows = []) {
    const slots = windows.length ? windows : [{ windowDurationMins: 300 }, { windowDurationMins: 10080 }];
    renderCreditWindows(button, slots.map(w => ({
      label: w.windowDurationMins === 300 ? '5H' : w.windowDurationMins === 10080 ? '周' : w.windowDurationMins >= 1440 ? Math.floor(w.windowDurationMins / 1440) + '天' : (w.windowDurationMins || '') + '分钟',
      // Past its reset the old percentage no longer means anything.
      remaining: w.resetsAt * 1000 <= Date.now() ? '—' : codexRemaining(w),
      countdown: w.resetsAt * 1000 <= Date.now() ? '' : resetCountdown(w.resetsAt),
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
      // A saved CLI snapshot can be older than what a turn already reported.
      const known = usage.provider === 'claude' && usageFor(item.id);
      if (known && usage.fetchedAt < known.fetchedAt) usage = known;
      storeProfileUsage(item, { ...usage, fetchedAt: usage.fetchedAt || Date.now() }); renderList(); if (item.id === focused()?.id) renderAccountStats(item); void maybeAutoSwitch(item);
      if (['codex', 'claude'].includes(usage.provider)) {
        const limits = codexLimits(usage);
        const windows = usage.provider === 'claude'
          ? claudeWindows(limits)
          : [limits?.primary, limits?.secondary, limits?.monthly].filter(w => w && Number.isFinite(w.usedPercent));
        if (windows.length || !cached?.html) {
          renderQuotaWindows(button, windows);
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
    if (!['codex', 'claude'].includes(item.provider) || !usage?.rateLimits) return;
    const previous = usageFor(item.id);
    const oldLimits = previous?.rateLimits;
    const incoming = usage.rateLimits;
    usage = { ...previous, ...usage, fetchedAt: Date.now(), rateLimits: { ...oldLimits, ...incoming } };
    const cached = creditRefreshes.get(item.id);
    const button = document.createElement('button');
    if (cached?.html) button.innerHTML = cached.html;
    applyUsage(item, { ...usage, provider: item.provider }, button, cached);
    if (item.provider === 'claude') {
      if (cached) Object.assign(cached, { failed: '', title: button.title });
      if (state.selected === item.id) renderCreditPlaceholder();
      return;
    }
    const next = { ...cached, html: button.innerHTML, text: button.textContent, title: button.title };
    creditRefreshes.set(item.id, next);
    if (state.selected === item.id) { $('#credit-usage').innerHTML = next.html; $('#credit-usage').title = next.title; }
  }
  async function refreshCredits(force = false, item = selected(), silent = false, afterTurn = false) {
    if (!item || item.status !== 'running') return;
    if (!force) {
      if (state.selected === item.id && !silent) renderCreditPlaceholder();
      const cached = creditRefreshes.get(item.id);
      // Claude turns report quota themselves; only ask the CLI once that goes stale.
      const claude = item.provider === 'claude';
      const checkedAt = Math.max(cached?.checkedAt || 0, (claude && usageFor(item.id)?.fetchedAt) || 0);
      if (!['ccr', 'antigravity', 'claude'].includes(item.provider) || cached?.pending || Date.now() - checkedAt < (claude ? CLAUDE_STALE_MS : 60000)) return;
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
    const refresh = { ...cached, pending: true, refreshAfterTurn: false, checkedAt: Date.now(), error: '', failed: '' };
    creditRefreshes.set(id, refresh);
    let failed = false;
    const done = loadingRegion(button);
    try {
      const { usage } = await api(`/api/instances/${id}/usage`, 'POST', {}, { retry: false });
      if (creditRefreshes.get(id) === refresh) applyUsage(item, usage, button, cached);
    } catch (e) {
      if (item.provider === 'claude') refresh.failed = e.message;
      if (silent) { failed = true; return; }
      button.title = e.message + ' · 点击重试';
      if (item.provider === 'antigravity') refresh.error = button.title;
    }
    finally {
      done();
      refresh.pending = false;
      if (refresh.refreshAfterTurn) queueMicrotask(() => refreshCredits(true, item, true));
      if (failed) {
        if (refresh.failed && state.selected === id) renderCreditPlaceholder();
        return;
      }
      if (creditRefreshes.get(id) !== refresh) { creditRefreshes.get(id).pending = false; return; }
      refresh.text = button.textContent; refresh.html = button.innerHTML; refresh.title = button.title;
      document.querySelectorAll('#instance-list .profile-refresh').forEach(control => {
        if (control.dataset.id === id) control.title = refresh.title || '查询额度';
      });
      if (state.selected === id) {
        if (['antigravity', 'claude'].includes(item.provider)) renderCreditPlaceholder();
        else { $('#credit-usage').innerHTML = refresh.html; $('#credit-usage').title = refresh.title; }
      }
    }
  }
  setInterval(() => {
    const item = selected();
    if (item?.provider === 'claude') {
      if ($('#credit-usage').dataset.profile === item.id) renderCreditPlaceholder();
      if (item.status === 'running') void refreshCredits(false, item, true);
      return;
    }
    if (!item?.sessionId || item.status !== 'running' || !['codex', 'ccr', 'deepseek'].includes(item.provider)) return;
    const now = Date.now(), activity = activityFor(`${item.id}:${item.sessionId}`);
    if (activity.replyPending) activity.lastDialogueAt = now;
    if (!activity.lastDialogueAt || now - activity.lastDialogueAt >= 60000) return;
    const cached = creditRefreshes.get(item.id);
    if (cached?.pending || now - (cached?.checkedAt || 0) < 60000) return;
    void refreshCredits(true, item, true);
  }, 5000)?.unref?.();
  $('#credit-usage').onclick = () => refreshCredits(true);
  function bindEvents(item, onEvent) {
    onEvent('account-usage', usage => acceptUsage(item, usage));
    if (item.provider === 'ccr') onEvent('task', task => {
      if (task.kind === 'prompt' && task.finishedAt) void refreshCredits(true, item, true, true);
    });
  }
  return { bindEvents, syncSelectedUsage, renderSessionUsage, renderCreditPlaceholder, refreshCredits, acceptUsage };
}
