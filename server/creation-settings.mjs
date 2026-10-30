import { persistedSwitches, switchDefaults, SWITCH_KEYS, liveSettingPatch, sessionWorkSettings } from '../shared/policies/settings.js';
// Templates are copied only at creation/migration. Reads never consult a parent.
export function copySettings(source = {}, patch = {}) {
  if (!source || !patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('设置格式错误');
  const value = { ...switchDefaults(), threshold: 80, ...source, ...patch };
  if (SWITCH_KEYS.some(key => typeof value[key] !== 'boolean')) throw new Error('开关必须为布尔值');
  if (!Number.isInteger(value.threshold) || value.threshold < 1 || value.threshold > 100) throw new Error('压缩阈值须为 1–100 的整数');
  const reasoningEffort = value.reasoningEffort ?? '';
  if (typeof reasoningEffort !== 'string' || !/^[a-z_]{0,40}$/.test(reasoningEffort)) throw new Error('思维深度格式错误');
  const model = value.model ?? '';
  if (typeof model !== 'string' || model.length > 160 || /[\x00-\x1f]/.test(model)) throw new Error('模型格式错误');
  return { model, reasoningEffort, ...Object.fromEntries(SWITCH_KEYS.map(key => [key, value[key]])), threshold: value.threshold };
}
export function migrateCreationSettings(app, profiles, conversations, defaults) {
  app.tools = Object.fromEntries(['kiro', 'codex'].map(provider => [provider, copySettings({ ...app.tools?.[provider], ...persistedSwitches(app.tools?.[provider]) })]));
  for (const profile of profiles.values()) {
    profile.settings = copySettings(app.tools[profile.provider || 'kiro'], { model: profile.defaultModel || '', ...profile.settings, ...persistedSwitches(profile.settings, app.tools[profile.provider || 'kiro']) });
    profile.settingsSource = profile.settingsSource === 'global' ? 'global' : 'remembered';
    if (profile.settingsSource === 'global') profile.settings = copySettings(app.tools[profile.provider || 'kiro']);
    for (const entry of conversations.get(profile.id)?.values() || []) {
      const previous = entry.workState || {};
      entry.settings = copySettings(profile.settings, { model: entry.session?.configOptions?.find(o => o.id === 'model')?.currentValue || profile.settings.model, ...entry.settings, ...persistedSwitches(entry.settings, profile.settings),
        ...liveSettingPatch(previous),
        ...(Number.isFinite(previous.threshold) ? { threshold: Math.min(100, Math.max(1, Math.round(previous.threshold))) } : {}),
        ...(typeof entry.trustAllTools === 'boolean' ? { trustAllTools: entry.trustAllTools } : {}) });
      entry.trustAllTools = entry.settings.trustAllTools;
      // Keep the work-state wire format for existing clients, with local values only.
      entry.workState = { ...previous, ...sessionWorkSettings(entry.settings) };
    }
  }
  app.creationDefaults = { ...defaults, ...app.creationDefaults };
  app.schemaVersion = Math.max(2, Number(app.schemaVersion) || 0);
}
