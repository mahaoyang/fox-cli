import { copySettings } from './creation-settings.mjs';

// settings is a complete creation snapshot. Only accounts explicitly following
// global defaults are refreshed; sessions always own independent snapshots.
export function refreshSessionDefaults(item, tools) {
  if (item.settingsSource === 'global') item.settings = copySettings(tools[item.provider || 'kiro']);
  return item.settings;
}

export function rememberSessionDefaults(item, entry, patch) {
  const pending = entry?.workState?.pendingModelOptions;
  const baseline = entry ? copySettings(entry.settings, {
    ...(pending?.model ? { model: pending.model } : {}),
    ...(pending?.effort ? { reasoningEffort: pending.effort } : {}),
  }) : item.settings;
  item.settings = copySettings(baseline, patch);
  item.settingsSource = 'remembered';
  return item.settings;
}
