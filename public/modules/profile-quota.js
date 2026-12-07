import { codexLimits, codexRemaining } from './codex-usage.js';
import { esc } from './ui.js';

const STORE_KEY = 'fox-profile-usage';
const usageByProfile = new Map();
// Keep the last snapshot (with the CLI's reset times) across restarts so exhaustion state survives.
try { for (const [id, usage] of Object.entries(JSON.parse(localStorage.getItem(STORE_KEY) || '{}'))) if (usage && typeof usage === 'object') usageByProfile.set(id, usage); } catch {}
function persistUsage() { try { localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(usageByProfile))); } catch {} }

export function usageFor(id) { return usageByProfile.get(id); }

export function formatCcrPoints(micros) {
  const value = BigInt(micros);
  const fraction = (value % 1000000n).toString().padStart(6, '0').replace(/0{1,4}$/, '');
  return `${value / 1000000n}.${fraction}`;
}

export function quotaValues(provider, usage) {
  if (provider === 'ccr') {
    const remaining = usage?.remaining_micros;
    return { top: '', bottom: remaining === null ? '不限额' : typeof remaining === 'string' && /^\d+$/.test(remaining) ? formatCcrPoints(remaining) : '' };
  }
  if (provider === 'deepseek') {
    const balance = usage?.balance_infos?.[0];
    return { top: '', bottom: balance ? `${balance.currency === 'CNY' ? '¥' : '$'}${balance.total_balance}` : '' };
  }
  if (['codex', 'claude'].includes(provider)) {
    const limits = codexLimits(usage);
    const windows = [limits?.primary, limits?.secondary];
    const remaining = duration => {
      const window = windows.find(w => w?.windowDurationMins === duration && Number.isFinite(w.usedPercent));
      return window ? codexRemaining(window) : '';
    };
    return { top: remaining(300), bottom: remaining(10080) };
  }
  const credit = usage?.usageBreakdowns?.find(x => x.resourceType === 'CREDIT');
  const bottom = credit?.hasLimit === false ? '∞' : Number.isFinite(credit?.limit) && Number.isFinite(credit?.used)
    ? Math.max(0, credit.limit - credit.used).toLocaleString('zh-CN', { maximumFractionDigits: 0 }) : '';
  return { top: '', bottom };
}

function contents(profile, usage) {
  const { top, bottom } = quotaValues(profile.provider, usage);
  return `${top ? `<span class="profile-quota-top" title="5H 剩余 ${esc(top)}">${esc(top)}</span>` : ''}${bottom ? `<span class="profile-quota-bottom" title="${['codex', 'claude'].includes(profile.provider) ? '周剩余' : profile.provider === 'deepseek' ? '可用余额' : '剩余积分'} ${esc(bottom)}">${esc(bottom)}</span>` : ''}`;
}

export function profileQuota(profile) {
  return `<span class="profile-quota" data-profile-quota="${esc(profile.id)}">${contents(profile, usageByProfile.get(profile.id))}</span>`;
}

export function storeProfileUsage(profile, usage) {
  usageByProfile.set(profile.id, usage); persistUsage();
  for (const node of document.querySelectorAll('[data-profile-quota]')) {
    if (node.dataset.profileQuota === profile.id) node.innerHTML = contents(profile, usage);
  }
}
