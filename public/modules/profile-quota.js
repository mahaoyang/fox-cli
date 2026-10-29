import { codexLimits, codexWeekRemaining } from './codex-usage.js';
import { esc } from './ui.js';

const usageByProfile = new Map();

export function quotaValues(provider, usage) {
  if (provider === 'codex') {
    const limits = codexLimits(usage);
    const windows = [limits?.primary, limits?.secondary];
    const remaining = duration => {
      const window = windows.find(w => w?.windowDurationMins === duration && Number.isFinite(w.usedPercent));
      return window ? `${Math.max(0, Math.min(100, 100 - window.usedPercent)).toFixed(0)}%` : '';
    };
    return { top: remaining(300), bottom: codexWeekRemaining(usage) };
  }
  const credit = usage?.usageBreakdowns?.find(x => x.resourceType === 'CREDIT');
  const bottom = credit?.hasLimit === false ? '∞' : Number.isFinite(credit?.limit) && Number.isFinite(credit?.used)
    ? Math.max(0, credit.limit - credit.used).toLocaleString('zh-CN', { maximumFractionDigits: 0 }) : '';
  return { top: '', bottom };
}

function contents(profile, usage) {
  const { top, bottom } = quotaValues(profile.provider, usage);
  return `${top ? `<span class="profile-quota-top" title="5H 剩余 ${esc(top)}">${esc(top)}</span>` : ''}${bottom ? `<span class="profile-quota-bottom" title="${profile.provider === 'codex' ? '周剩余积分' : '剩余积分'} ${esc(bottom)}">${esc(bottom)}</span>` : ''}`;
}

export function profileQuota(profile) {
  return `<span class="profile-quota" data-profile-quota="${esc(profile.id)}">${contents(profile, usageByProfile.get(profile.id))}</span>`;
}

export function storeProfileUsage(profile, usage) {
  usageByProfile.set(profile.id, usage);
  for (const node of document.querySelectorAll('[data-profile-quota]')) {
    if (node.dataset.profileQuota === profile.id) node.innerHTML = contents(profile, usage);
  }
}
