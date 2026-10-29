// Single catalog for durable settings. Lower levels take creation snapshots;
// they never read a live parent. UI preferences have a separate global owner.
export const SETTING_SCHEMA = Object.freeze({
  trustAllTools: Object.freeze({label:'跳过审核', default:true, legacyDefault:true, legacyInherit:true, levels:['cli','profile','session'], live:false}),
  autoResize: Object.freeze({label:'自动缩图', default:true, legacyDefault:true, levels:['cli','profile','session'], live:true}),
  autoCompact: Object.freeze({label:'自动压缩', default:false, legacyDefault:false, legacyInherit:true, levels:['cli','profile','session'], live:true}),
});
export const SWITCH_KEYS = Object.freeze(Object.keys(SETTING_SCHEMA));
export function switchDefaults() {
  return Object.fromEntries(SWITCH_KEYS.map(key => [key, SETTING_SCHEMA[key].default]));
}
// Read-time normalization for persisted/older payloads. Explicit booleans win;
// missing/null/invalid legacy values use the field's documented legacy default.
export function persistedSwitches(value = {}, parent = {}) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(SWITCH_KEYS.map(key => [key, typeof input[key] === 'boolean' ? input[key] : SETTING_SCHEMA[key].legacyInherit && typeof parent?.[key] === 'boolean' ? parent[key] : SETTING_SCHEMA[key].legacyDefault]));
}
export function liveSettingPatch(value = {}) {
  return Object.fromEntries(SWITCH_KEYS.filter(key => SETTING_SCHEMA[key].live && typeof value[key] === 'boolean').map(key => [key,value[key]]));
}
export function sessionWorkSettings(settings) {
  return { ...liveSettingPatch(persistedSwitches(settings)), threshold: settings?.threshold ?? 80 };
}
// A pre-session composer is a view of its current profile template, not a
// session snapshot. Ignore settings left in older @new work records.
export function composerWorkSettings(item, work = {}) {
  return item?.sessionId ? work : { ...work, ...sessionWorkSettings(item?.settings) };
}
export function sessionImageResize(item, work = {}) {
  if (!item?.sessionId) return persistedSwitches(item?.settings).autoResize;
  const entry = item?.conversations?.find(entry => entry.sessionId === item.sessionId);
  // Fallbacks are same-session snapshots, never current CLI/profile defaults.
  return typeof work?.autoResize === 'boolean' ? work.autoResize : persistedSwitches(entry?.settings).autoResize;
}

// Standard switch markup for settings forms. IDs are assigned by the caller;
// all labels/defaults/order come from the catalog.
export function settingSwitches(values = {}, { level, idPrefix = '', ids = {}, dataSetting = false, liveOnly = false } = {}) {
  return SWITCH_KEYS.filter(key => SETTING_SCHEMA[key].levels.includes(level) && (!liveOnly || SETTING_SCHEMA[key].live)).map(key => {
    const field = SETTING_SCHEMA[key];
    return `<label class="checkbox-label"><input ${dataSetting ? `data-setting="${key}"` : `id="${ids[key] || idPrefix + key}"`} type="checkbox" role="switch" ${(values[key] ?? field.default) ? 'checked' : ''}>${field.label}</label>`;
  }).join('');
}
