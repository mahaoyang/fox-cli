export function validateRetention(value = {}) {
  const enabled = value.enabled ?? false, days = value.days ?? 30;
  if (typeof enabled !== 'boolean' || !Number.isInteger(days) || days < 1 || days > 36500) throw new Error('保留天数须为 1–36500 的整数');
  return { enabled, days };
}
