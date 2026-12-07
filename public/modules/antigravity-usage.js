function modelFamily(name) {
  if (/\bgemini\b/i.test(name)) return 'gemini';
  if (/\b(?:claude|gpt)\b/i.test(name)) return 'claude-gpt';
}

export function antigravityQuotaForModel(usage, model) {
  const family = modelFamily(model?.name) || modelFamily(model?.value);
  if (!family) return;
  const groups = antigravityQuotaGroups(usage).filter(group => modelFamily(group.name) === family);
  if (groups.length === 1) return groups[0];
}

const quotaWindowOrder = { '5h': 0, weekly: 1 };

export function antigravityQuotaGroups(usage) {
  return (usage?.groups || []).map(({ name, buckets }) => ({
    name,
    buckets: buckets.map(bucket => ({
      window: bucket.window,
      resetsAt: bucket.resetsAt,
      label: ({ '5h': '5 小时', weekly: '每周' })[bucket.window] || bucket.name,
      remaining: Number.isFinite(bucket.remainingFraction)
        ? Math.max(0, Math.min(1, bucket.remainingFraction)).toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 2 }) : '—',
      reset: bucket.resetsAt ? new Date(bucket.resetsAt).toLocaleString('zh-CN') : '',
    })).sort((a, b) => (quotaWindowOrder[a.window] ?? 2) - (quotaWindowOrder[b.window] ?? 2)),
  }));
}
