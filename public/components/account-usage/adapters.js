// What differs per CLI about account quota. credits.js (the standard layer) owns
// fetching, caching and failure display, and never names a CLI.
import { antigravityQuotaForModel, antigravityQuotaGroups } from './antigravity-usage.js';
import { codexRemaining } from './codex-usage.js';
import { accountRateLimits, billingResetSeconds, creditAllowance, creditRemaining, quotaResetPassed } from '../../../shared/policies/account-quota.js';
import { exactCountdown, resetCountdown, billingResetCountdown, shortCountdown } from './countdown.js';

const MINUTE = 60000;

function renderWindows(button, windows) {
  const parts = windows.map(({ label, remaining, countdown }) => {
    const group = document.createElement('span');
    group.className = 'credit-window';
    for (const [kind, value] of [['label', label], ['percent', remaining], ['countdown', shortCountdown(countdown || '')]]) {
      if (!value) continue;
      const span = document.createElement('span'); span.className = `credit-${kind}`; span.textContent = value; group.append(span);
    }
    return group;
  });
  button.replaceChildren();
  button.append(...parts);
}

const EMPTY_WINDOWS = [{ windowDurationMins: 300 }, { windowDurationMins: 10080 }];
const windowLabel = minutes => minutes === 300 ? '5H' : minutes === 10080 ? '周' : minutes >= 1440 ? Math.floor(minutes / 1440) + '天' : (minutes || '') + '分钟';
const windowName = minutes => minutes === 300 ? '5 小时' : minutes === 10080 ? '每周' : windowLabel(minutes);
// Tabs make the tooltip line the windows up in columns.
const quotaLine = (name, remaining, resetsAt) => {
  const left = exactCountdown(resetsAt / 1000);
  return [name, remaining, ...(left ? [`${left}后重置`] : [])].join('\t');
};

// Rate-limit windows (percent of an allowance that resets), shared by two CLIs.
function windowed(provider, pickWindows) {
  const windowFor = (limits, duration) =>
    [limits?.primary, limits?.secondary].find(candidate => candidate?.windowDurationMins === duration);
  return {
    refreshTitle: '剩余额度\n点击刷新',
    acceptPush: usage => !!accountRateLimits(provider, usage),
    topTitle: '5H 剩余',
    bottomTitle: '周剩余',
    quota(usage, now) {
      const limits = accountRateLimits(provider, usage);
      const remaining = duration => {
        const window = windowFor(limits, duration);
        return Number.isFinite(window?.usedPercent) && !quotaResetPassed(window.resetsAt, now) ? codexRemaining(window) : '';
      };
      return { top: remaining(300), bottom: remaining(10080) };
    },
    render(button, usage) {
      const limits = accountRateLimits(provider, usage);
      const windows = pickWindows(limits);
      const rows = (windows.length ? windows : EMPTY_WINDOWS).map(w => {
        // Past its reset the old percentage no longer means anything.
        const expired = quotaResetPassed(w.resetsAt, Date.now());
        return { minutes: w.windowDurationMins, remaining: expired ? '—' : codexRemaining(w), resetsAt: expired ? 0 : w.resetsAt };
      });
      renderWindows(button, rows.map(row => ({ label: windowLabel(row.minutes), remaining: row.remaining, countdown: resetCountdown(row.resetsAt) })));
      return usage ? [
        limits?.planType ? `剩余额度 · ${limits.planType}` : '剩余额度',
        ...rows.map(row => quotaLine(windowName(row.minutes), row.remaining, row.resetsAt * 1000)),
      ].join('\n') : '';
    },
    // Turns report one window at a time; keep the others.
    merge(usage, previous) {
      const rateLimits = { ...accountRateLimits(provider, previous), ...accountRateLimits(provider, usage) };
      const merged = { ...previous, ...usage, rateLimits };
      if (provider === 'codex' && (previous?.rateLimitsByLimitId || usage.rateLimitsByLimitId)) {
        merged.rateLimitsByLimitId = { ...previous?.rateLimitsByLimitId, ...usage.rateLimitsByLimitId, codex: rateLimits };
      }
      return merged;
    },
    cells(quota, usage) {
      const limits = accountRateLimits(provider, usage);
      return [
        ['5 小时剩余', quota.top, windowFor(limits, 300)?.resetsAt],
        ['每周剩余', quota.bottom, windowFor(limits, 10080)?.resetsAt],
      ];
    },
  };
}

const balance = (label, refreshTitle, describe, resetAt) => ({
  refreshTitle,
  render(button, usage) {
    if (!usage) { button.textContent = `${label} —`; return ''; }
    return describe(button, usage);
  },
  cells: (quota, usage) => [[label === '余额' ? '可用余额' : '剩余积分', quota.bottom, resetAt?.(usage)]],
});

function formatCcrPoints(micros) {
  const centis = (BigInt(micros) + 5000n) / 10000n;
  const fraction = (centis % 100n).toString().padStart(2, '0');
  return `${centis / 100n}.${fraction}`;
}

function ccrQuota(usage) {
  const remaining = usage?.remaining_micros;
  return { top: '', bottom: remaining === null ? '不限额' : typeof remaining === 'string' && /^\d+$/.test(remaining) ? formatCcrPoints(remaining) : '' };
}

// refresh policy: onView = re-query when shown and older than this; whileActive =
// poll during recent dialogue; whileIdle = poll the selected account at that same
// onView age; afterReply = query when a reply finishes.
const USAGE_ADAPTERS = {
  claude: {
    ...windowed('claude', limits => [limits?.primary || EMPTY_WINDOWS[0], limits?.secondary || EMPTY_WINDOWS[1]]),
    // Replies report quota themselves; only ask the CLI once that goes stale.
    refresh: { onView: 15 * MINUTE, whileIdle: true },
    flagStale: true,
  },
  codex: {
    ...windowed('codex', limits => [limits?.primary, limits?.secondary, limits?.monthly].filter(w => w && Number.isFinite(w.usedPercent))),
    refresh: { whileActive: true },
  },
  ccr: {
    ...balance('积分', '剩余积分\n点击刷新', (button, usage) => {
      button.textContent = `积分 ${ccrQuota(usage).bottom}`;
      return `剩余积分 ${ccrQuota(usage).bottom}\n此 Key 已用 ${formatCcrPoints(usage.used_micros)}`;
    }),
    quota: ccrQuota,
    bottomTitle: '剩余积分',
    refresh: { onView: MINUTE, whileActive: true, afterReply: true },
  },
  deepseek: {
    ...balance('余额', '账户余额\n点击刷新', (button, usage) => {
      const balances = usage.balance_infos || [];
      button.textContent = balances.length ? balances.map(b => `余额 ${b.currency} ${b.total_balance}`).join(' · ') : '余额 —';
      return ['账户余额', ...balances.map(b => `${b.currency} 充值余额 ${b.topped_up_balance}，赠送 ${b.granted_balance}`)].join('\n');
    }),
    quota(usage) {
      const balance = usage?.balance_infos?.[0];
      return { top: '', bottom: balance ? `${balance.currency === 'CNY' ? '¥' : '$'}${balance.total_balance}` : '' };
    },
    bottomTitle: '可用余额',
    refresh: { whileActive: true },
  },
  antigravity: {
    refreshTitle: '剩余额度\n点击刷新',
    followsModel: true,
    render(button, usage, { model, error }) {
      const group = antigravityQuotaForModel(usage, model);
      if (group?.buckets.length) {
        renderWindows(button, group.buckets.map(bucket => ({
          label: ({ '5h': '5H', weekly: '周' })[bucket.window] || bucket.label,
          remaining: bucket.remaining,
          countdown: resetCountdown(bucket.resetsAt / 1000),
        })));
      } else button.textContent = '额度 —';
      return [group ? `剩余额度 · ${group.name}` : '剩余额度', ...(group?.buckets || []).map(bucket => quotaLine(bucket.label, bucket.remaining, bucket.resetsAt)), ...(error ? [error] : [])].join('\n');
    },
    cells: () => [],
    groups: antigravityQuotaGroups,
    refresh: { onView: MINUTE },
  },
  kiro: {
    ...balance('积分', '剩余积分\n点击刷新', (button, usage) => {
      const credit = creditAllowance(usage), remaining = creditRemaining(credit);
      const valid = Number.isFinite(remaining);
      button.textContent = !credit ? '积分 —' : credit.hasLimit === false ? '积分 ∞' : valid ? `${usage.bonusCredits?.length || usage.addOnCredits?.length ? '套餐余量' : '积分'} ${remaining.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}` : '积分 —';
      const countdown = billingResetCountdown(usage.billingCycleReset);
      if (countdown) button.append(` ${shortCountdown(countdown)}`);
      const left = exactCountdown(billingResetSeconds(usage.billingCycleReset));
      const extra = [['奖励', usage.bonusCredits], ['加购', usage.addOnCredits]].filter(([, list]) => list?.length).map(([name, list]) => `${name}积分 ${list.length} 笔`);
      return [
        usage.planName ? `积分 · ${usage.planName}` : '积分',
        valid && credit.hasLimit !== false ? `已用 ${[credit.used, credit.limit].map(n => n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })).join(' / ')}` : '',
        left ? `${left}后重置` : '',
        extra.length ? `另有${extra.join('、')}` : '',
      ].filter(Boolean).join('\n');
    }, usage => billingResetSeconds(usage?.billingCycleReset)),
    // An incomplete answer must not replace a good one.
    merge(usage, previous) {
      return previous && creditRemaining(creditAllowance(usage)) == null ? previous : usage;
    },
    quota(usage) {
      const remaining = creditRemaining(creditAllowance(usage));
      return { top: '', bottom: remaining === Infinity ? '∞' : remaining?.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) || '' };
    },
    bottomTitle: '剩余积分',
    sessionCredits: true,
    refresh: {},
  },
};
export const usageAdapter = provider => Object.hasOwn(USAGE_ADAPTERS, provider) ? USAGE_ADAPTERS[provider] : USAGE_ADAPTERS.kiro;

export function quotaValues(provider, usage, now = Date.now()) {
  return usageAdapter(provider).quota?.(usage, now) || { top: '', bottom: '' };
}
