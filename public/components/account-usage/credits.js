import { quotaValues, usageAdapter } from './adapters.js';
import { storeProfileUsage, usageFor } from './profile-quota.js';
import { $, esc } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { exactCountdown, shortTime } from './countdown.js';

function summaryCell(label, value, resetsAt) {
  const countdown = exactCountdown(resetsAt);
  return { label, value, countdown, resetTime: countdown ? new Date(resetsAt * 1000).toLocaleString('zh-CN') : '' };
}

export const accountUsage = {
  read: usageFor,
  row(item) {
    const { top, bottom } = quotaValues(item.provider, usageFor(item.id));
    const { topTitle, bottomTitle } = usageAdapter(item.provider);
    const first = top ? `<span class="profile-quota-top" title="${esc(topTitle)} ${esc(top)}">${esc(top)}</span>` : '';
    const second = bottom ? `<span class="profile-quota-bottom" title="${esc(bottomTitle)}">${esc(bottom)}</span>` : '';
    return `<span class="profile-quota" data-profile-quota="${esc(item.id)}">${first}${second}</span>`;
  },
  summary(item) {
    const usage = usageFor(item.id), adapter = usageAdapter(item.provider);
    const groups = (adapter.groups?.(usage) || []).map(group => ({
      name: group.name,
      cells: group.buckets.map(bucket => summaryCell(bucket.label + '剩余', bucket.remaining, bucket.resetsAt / 1000)),
    }));
    const cells = adapter.cells(quotaValues(item.provider, usage), usage).map(cell => summaryCell(...cell));
    if (adapter.groups && !groups.length) cells.push(summaryCell('额度', '—'));
    return { cells, groups };
  },
};

// Standard layer: the stored snapshot is the only source of what is shown, and
// quota refreshes stay out of the prompt path. CLI differences live in adapters.js.
export function createCredits({ state, selected, currentModel, activityFor, focused, renderList, renderAccountStats, maybeAutoSwitch }) {
  const refreshes = new Map();
  function renderSessionUsage(item, messages) {
    const element = $('#session-credits');
    const visible = !!item?.provider && !!usageAdapter(item.provider).sessionCredits && !!item.sessionId;
    element.classList.toggle('hidden', !visible);
    if (!visible) return;
    const counted = messages.filter(message => ['assistant', 'status'].includes(message.role) && !message.historyOnly && Number.isFinite(message.credits));
    const total = counted.reduce((sum, message) => sum + message.credits, 0);
    const estimated = counted.some(message => message.creditsEstimated);
    element.textContent = `已用 ${estimated ? '约 ' : ''}${total.toFixed(2)} 积分`;
    element.title = `本会话累计用量\n${estimated ? '含估算：中断的回复和压缩按账户积分变化推算' : '以 CLI 上报为准'}`;
  }
  function syncSelectedUsage() {
    if ($('#credit-usage').dataset.profile !== (state.selected || '')) renderCreditPlaceholder();
  }
  function renderCreditPlaceholder() {
    const item = selected();
    const button = $('#credit-usage');
    button.disabled = false;
    button.dataset.profile = state.selected || '';
    button.dataset.provider = item?.provider || 'kiro';
    delete button.dataset.stale;
    if (!item) { button.textContent = '—'; button.title = '额度\n选择配置后显示'; return; }
    const adapter = usageAdapter(item.provider), usage = usageFor(item.id), failed = refreshes.get(item.id)?.failed;
    const title = adapter.render(button, usage, { model: adapter.followsModel ? currentModel() : undefined, error: failed ? `${failed} · 点击重试` : '' });
    if (failed) {
      button.dataset.stale = '';
      const at = usage?.fetchedAt ? shortTime(usage.fetchedAt) : '';
      button.title = `额度刷新失败\n${failed}\n${at ? `当前显示 ${at} 的数据 · ` : ''}点击重试`;
    } else button.title = title || adapter.refreshTitle;
  }
  function applyUsage(item, usage) {
    const adapter = usageAdapter(item.provider), previous = usageFor(item.id);
    usage = { ...usage, fetchedAt: usage.fetchedAt || Date.now() };
    // A saved CLI snapshot can be older than what a reply already reported.
    if (previous?.fetchedAt > usage.fetchedAt) usage = previous;
    else if (adapter.merge) usage = adapter.merge(usage, previous);
    storeProfileUsage(item, usage);
    renderList(); if (item.id === focused()?.id) renderAccountStats(item);
    void maybeAutoSwitch(item);
  }
  // Pushed by the CLI alongside its replies.
  function acceptUsage(item, usage) {
    if (!usageAdapter(item.provider).acceptPush?.(usage)) return;
    applyUsage(item, { ...usage, provider: item.provider, fetchedAt: Date.now() });
    const refresh = refreshes.get(item.id);
    if (refresh) { refresh.failed = ''; if (refresh.pending) refresh.superseded = true; }
    if (state.selected === item.id) renderCreditPlaceholder();
  }
  async function refreshCredits(force = false, item = selected(), silent = false, afterTurn = false) {
    if (!item || item.status !== 'running') return;
    const previous = refreshes.get(item.id);
    if (!force) {
      if (state.selected === item.id && !silent) renderCreditPlaceholder();
      const { onView } = usageAdapter(item.provider).refresh;
      const checkedAt = Math.max(previous?.checkedAt || 0, usageFor(item.id)?.fetchedAt || 0);
      if (!onView || previous?.pending || Date.now() - checkedAt < onView) return;
    }
    if (previous?.pending) {
      if (afterTurn) previous.refreshAfterTurn = true;
      return;
    }
    const id = item.id;
    const refresh = { pending: true, refreshAfterTurn: false, checkedAt: Date.now(), failed: '' };
    refreshes.set(id, refresh);
    let quiet = false;
    try {
      const { usage } = await api(`/api/instances/${id}/usage`, 'POST', {}, { retry: false });
      // A reply that reported during this read is newer than the read.
      if (!refresh.superseded) applyUsage(item, usage);
    } catch (error) {
      // Background failures stay silent unless the CLI's old numbers must be flagged.
      quiet = refresh.superseded || (silent && !usageAdapter(item.provider).flagStale);
      if (!quiet) refresh.failed = error.message;
    } finally {
      refresh.pending = false;
      if (refresh.refreshAfterTurn) queueMicrotask(() => refreshCredits(true, item, true));
      if (!quiet) document.querySelectorAll('#instance-list .profile-refresh').forEach(control => {
        if (control.dataset.id === id) control.title = refresh.failed ? `${refresh.failed} · 点击重试` : '查询额度';
      });
      if (state.selected === id && !quiet) renderCreditPlaceholder();
    }
  }
  setInterval(() => {
    // The account being inspected can differ from the active chat, or be offline.
    if ($('#accounts-modal:not(.hidden) .account-countdown')) renderAccountStats();
    const item = selected();
    if (!item) return;
    const policy = usageAdapter(item.provider).refresh;
    // Countdowns keep moving between quota reads.
    if ($('#credit-usage').dataset.profile === item.id) renderCreditPlaceholder();
    if (policy.whileIdle) {
      if (item.status === 'running') void refreshCredits(false, item, true);
      return;
    }
    if (!item.sessionId || item.status !== 'running' || !policy.whileActive) return;
    const now = Date.now(), activity = activityFor(`${item.id}:${item.sessionId}`);
    if (activity.replyPending) activity.lastDialogueAt = now;
    if (!activity.lastDialogueAt || now - activity.lastDialogueAt >= 60000) return;
    const previous = refreshes.get(item.id);
    if (previous?.pending || now - (previous?.checkedAt || 0) < 60000) return;
    void refreshCredits(true, item, true);
  }, 5000)?.unref?.();
  $('#credit-usage').onclick = () => refreshCredits(true);
  function bindEvents(item, onEvent) {
    onEvent('account-usage', usage => acceptUsage(item, usage));
    if (usageAdapter(item.provider).refresh.afterReply) onEvent('task', task => {
      if (task.kind === 'prompt' && task.finishedAt) void refreshCredits(true, item, true, true);
    });
  }
  return { bindEvents, syncSelectedUsage, renderSessionUsage, renderCreditPlaceholder, refreshCredits, acceptUsage };
}
