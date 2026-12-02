import { persistedSwitches, switchDefaults, SWITCH_KEYS } from '../../shared/policies/settings.js';
// Templates are copied only at creation. Reads never consult a parent.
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
// Normalizes global and account templates at startup. Sessions own their settings.
export function normalizeCreationSettings(app, profiles) {
  app.tools = Object.fromEntries(['kiro', 'codex', 'deepseek', 'ccr', 'antigravity', 'claude'].map(provider => [provider, copySettings({ ...app.tools?.[provider], ...persistedSwitches(app.tools?.[provider]) })]));
  for (const profile of profiles.values()) {
    const template = app.tools[profile.provider || 'kiro'];
    profile.settingsSource = profile.settingsSource === 'global' ? 'global' : 'remembered';
    profile.settings = profile.settingsSource === 'global' ? copySettings(template)
      : copySettings(template, { model: profile.defaultModel || '', ...profile.settings, ...persistedSwitches(profile.settings) });
  }
  app.creationDefaults = { ...app.creationDefaults };
}
