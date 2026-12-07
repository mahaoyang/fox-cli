// What differs per CLI about account quota. credits.js (the standard layer) owns
// fetching, caching and failure display, and never names a CLI.
import { antigravityQuotaForModel, antigravityQuotaGroups } from '../../modules/antigravity-usage.js';
import { codexRemaining } from '../../modules/codex-usage.js';
import { accountRateLimits, creditAllowance, creditRemaining, quotaResetPassed } from '../../../shared/policies/account-quota.js';
import { resetCountdown, billingResetCountdown } from '../../modules/usage.js';

const MINUTE = 60000;

function renderWindows(button, windows) {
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

const EMPTY_WINDOWS = [{ windowDurationMins: 300 }, { windowDurationMins: 10080 }];
const windowLabel = minutes => minutes === 300 ? '5H' : minutes === 10080 ? '周' : minutes >= 1440 ? Math.floor(minutes / 1440) + '天' : (minutes || '') + '分钟';

// Rate-limit windows (percent of an allowance that resets), shared by two CLIs.
function windowed(provider, pickWindows) {
  return {
    refreshTitle: '刷新额度',
    acceptPush: usage => !!accountRateLimits(provider, usage),
    topTitle: '5H 剩余',
    bottomTitle: '周剩余',
    quota(usage, now) {
      const limits = accountRateLimits(provider, usage);
      const remaining = duration => {
        const window = [limits?.primary, limits?.secondary].find(candidate => candidate?.windowDurationMins === duration);
        return Number.isFinite(window?.usedPercent) && !quotaResetPassed(window.resetsAt, now) ? codexRemaining(window) : '';
      };
      return { top: remaining(300), bottom: remaining(10080) };
    },
    render(button, usage) {
      const limits = accountRateLimits(provider, usage);
      const windows = pickWindows(limits);
      renderWindows(button, (windows.length ? windows : EMPTY_WINDOWS).map(w => {
        // Past its reset the old percentage no longer means anything.
        const expired = quotaResetPassed(w.resetsAt, Date.now());
        return { label: windowLabel(w.windowDurationMins), remaining: expired ? '—' : codexRemaining(w), countdown: expired ? '' : resetCountdown(w.resetsAt) };
      }));
      return usage ? [limits?.planType ? `套餐 ${limits.planType}` : '套餐未知', ...windows.map(w => w.resetsAt ? '重置 ' + new Date(w.resetsAt * 1000).toLocaleString('zh-CN') : ''), '点击刷新'].filter(Boolean).join('\n') : '';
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
    cells: quota => [['5 小时剩余', quota.top], ['每周剩余', quota.bottom]],
  };
}

const balance = (label, refreshTitle, describe) => ({
  refreshTitle,
  render(button, usage) {
    if (!usage) { button.textContent = `${label} —`; return ''; }
    return describe(button, usage);
  },
  cells: quota => [[label === '余额' ? '可用余额' : '剩余积分', quota.bottom]],
});

function formatCcrPoints(micros) {
  const value = BigInt(micros);
  const fraction = (value % 1000000n).toString().padStart(6, '0').replace(/0{1,4}$/, '');
  return `${value / 1000000n}.${fraction}`;
}

function ccrQuota(usage) {
  const remaining = usage?.remaining_micros;
  return { top: '', bottom: remaining === null ? '不限额' : typeof remaining === 'string' && /^\d+$/.test(remaining) ? formatCcrPoints(remaining) : '' };
}

// refresh policy: onView = re-query when shown and older than this; whileActive =
// poll during recent dialogue; whileIdle = poll the selected account at that same
// onView age; afterReply = query when a reply finishes.
export const USAGE_ADAPTERS = {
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
    ...balance('剩余积分', '刷新积分', (button, usage) => {
      button.textContent = `剩余积分 ${ccrQuota(usage).bottom}`;
      return `Key 已消费 ${formatCcrPoints(usage.used_micros)} 积分 · 点击刷新`;
    }),
    quota: ccrQuota,
    bottomTitle: '剩余积分',
    refresh: { onView: MINUTE, whileActive: true, afterReply: true },
  },
  deepseek: {
    ...balance('余额', '刷新余额', (button, usage) => {
      const balances = usage.balance_infos || [];
      button.textContent = balances.length ? balances.map(b => `余额 ${b.currency} ${b.total_balance}`).join(' · ') : '余额 —';
      return [...balances.map(b => `${b.currency}：充值余额 ${b.topped_up_balance}，赠送余额 ${b.granted_balance}`), '点击刷新'].join('\n');
    }),
    quota(usage) {
      const balance = usage?.balance_infos?.[0];
      return { top: '', bottom: balance ? `${balance.currency === 'CNY' ? '¥' : '$'}${balance.total_balance}` : '' };
    },
    bottomTitle: '可用余额',
    refresh: { whileActive: true },
  },
  antigravity: {
    refreshTitle: '点击刷新额度',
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
      return [group?.name, ...(group?.buckets || []).map(bucket => `${bucket.label}剩余 ${bucket.remaining}${bucket.reset ? `（${bucket.reset} 重置）` : ''}`), error || '点击刷新额度'].filter(Boolean).join('\n');
    },
    cells: () => [],
    groups: antigravityQuotaGroups,
    refresh: { onView: MINUTE },
  },
  kiro: {
    ...balance('积分', '刷新积分', (button, usage) => {
      const credit = creditAllowance(usage), remaining = creditRemaining(credit);
      const valid = Number.isFinite(remaining);
      button.textContent = !credit ? '积分 —' : credit.hasLimit === false ? '积分 ∞' : valid ? `${usage.bonusCredits?.length || usage.addOnCredits?.length ? '套餐余量' : '剩余积分'} ${remaining.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}` : '积分 —';
      const countdown = billingResetCountdown(usage.billingCycleReset);
      if (countdown) button.append(` · ${countdown}`);
      return [usage.planName, valid ? `已用 ${credit.used} / ${credit.limit}` : '', usage.billingCycleReset ? `重置 ${usage.billingCycleReset}` : '', ...(usage.bonusCredits || []).map(x => `奖励积分：${JSON.stringify(x)}`), ...(usage.addOnCredits || []).map(x => `加购积分：${JSON.stringify(x)}`), '点击刷新'].filter(Boolean).join('\n');
    }),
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
