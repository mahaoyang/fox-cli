import { providerFor } from './providers.js';

export function uniqueProfileName(value, profiles, excludeId) {
  const base = String(value || '').trim().slice(0, 48) || 'Kiro 配置';
  const names = new Set(Array.from(profiles).filter(item => !item.archived && item.id !== excludeId).map(item => item.name));
  let name = base;
  for (let index = 2; names.has(name); index++) {
    const suffix = ` (${index})`;
    name = base.slice(0, 48 - suffix.length) + suffix;
  }
  return name;
}

export function defaultProfileName(provider, profiles, systemMode = false) {
  const label = provider === 'claude' ? 'Claude' : provider === 'ccr' ? 'CCR' : providerFor({ provider }).name;
  const base = systemMode ? `${label} Local` : label;
  const names = new Set(Array.from(profiles).filter(item => !item.archived).map(item => item.name.toLowerCase()));
  let name = base;
  for (let index = 1; names.has(name.toLowerCase()); index++) {
    name = `${base}-${index}`;
  }
  return name;
}
