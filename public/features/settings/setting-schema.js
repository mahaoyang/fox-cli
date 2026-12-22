import { SETTING_SCHEMA, SWITCH_KEYS } from '../../../shared/policies/settings.js';
// Standard switch markup for settings forms. IDs are assigned by the caller;
// all labels/defaults/order come from the catalog.
export function settingSwitches(values = {}, { level, idPrefix = '', ids = {}, dataSetting = false, liveOnly = false, threshold = null } = {}) {
  return SWITCH_KEYS.filter(key => SETTING_SCHEMA[key].levels.includes(level) && (!liveOnly || SETTING_SCHEMA[key].live)).map(key => {
    const field = SETTING_SCHEMA[key];
    const toggle = `<label class="checkbox-label"><input ${dataSetting ? `data-setting="${key}"` : `id="${ids[key] || idPrefix + key}"`} type="checkbox" role="switch" ${(values[key] ?? field.default) ? 'checked' : ''}>${field.label}</label>`;
    if (key !== 'autoCompact' || !threshold) return toggle;
    const attribute = dataSetting ? 'data-setting="threshold"' : `id="${threshold.id}"`;
    return `<span class="setting-compact-group">${toggle}<label class="percentage-input" title="自动压缩阈值"><input ${attribute} type="number" min="1" max="100" value="${threshold.value ?? values.threshold ?? 80}" aria-label="自动压缩阈值"><span aria-hidden="true">%</span></label></span>`;
  }).join('');
}
