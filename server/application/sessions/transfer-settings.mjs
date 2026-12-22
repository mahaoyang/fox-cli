import { copySettings } from '../../domain/creation-settings.mjs';
import { sessionWorkSettings } from '../../../shared/policies/settings.js';
import { effortOption } from '../../../shared/policies/reasoning.js';
import { applySessionOptions, optionChoices } from '../../../shared/policies/config-options.js';
import { resetInjectedMounts } from '../../domain/session-mounts.mjs';

// Cross-CLI transfers carry portable preferences, never foreign model/effort IDs.
// Target account defaults are read anew on every hop, including a return trip.
export function transferSettings(source, target, entry) {
  const common = Object.fromEntries(['autoCompact'].filter(key => entry.settings?.[key] !== undefined).map(key => [key, entry.settings[key]]));
  const pending = entry.workState?.pendingModelOptions;
  return copySettings(target.settings, {
    ...common,
    ...(source.provider === target.provider ? {
      ...entry.settings,
      ...(pending?.model ? { model: pending.model } : {}),
      ...(pending?.effort ? { reasoningEffort: pending.effort } : {}),
    } : {}),
  });
}

export async function applyTransferSettings(created, settings, fallback, setOption) {
  // Models can change the effort catalog. Always read it after switching models.
  for (const key of ['model', 'reasoningEffort']) {
    const option = key === 'model' ? created.configOptions?.find(option => option.id === 'model') : effortOption(created.configOptions);
    if (!option) continue;
    const choices = optionChoices(option);
    const value = [settings[key], fallback[key]].find(value => value && choices.some(choice => choice.value === value));
    if (value && option.currentValue !== value) {
      const result = await setOption(option.id, value);
      applySessionOptions(created, result);
    }
  }
  return copySettings(settings, {
    model: created.configOptions?.find(option => option.id === 'model')?.currentValue || '',
    reasoningEffort: effortOption(created.configOptions)?.currentValue || '',
  });
}

export function transferredWorkState(work, settings, formatText = text => text) {
  const mounts = resetInjectedMounts(work?.mounts);
  return {
    ...(typeof work?.draft === 'string' ? { draft: formatText(work.draft) } : {}),
    ...(Array.isArray(work?.queue) ? { queue: structuredClone(work.queue).map(({ editing, ...entry }) => ({ ...entry, ...(typeof entry.text === 'string' ? { text: formatText(entry.text) } : {}) })) } : {}),
    ...(work?.queueEnabled === false ? { queueEnabled: false } : {}),
    ...(Array.isArray(work?.annotations) ? { annotations: structuredClone(work.annotations) } : {}),
    ...(mounts ? { mounts } : {}),
    ...sessionWorkSettings(settings), compactionBlocked: false, pendingModelOptions: null,
  };
}
