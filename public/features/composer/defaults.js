import { toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';
import { sessionCreationSettings, liveSettingPatch } from '../../../shared/policies/settings.js';
import { effortOption } from '../../../shared/policies/reasoning.js';

export function createComposerDefaults({ state, selected, resources, render }) {
  const writes = new Map(), versions = new Map(), pendingWrites = new Set();
  function snapshot(item) {
    if (!item.sessionId) return sessionCreationSettings(item.settings);
    const entry = item.conversations?.find(entry => entry.sessionId === item.sessionId);
    const work = resources.get(`${item.id}:${item.sessionId}`), pending = work.pendingModelOptions;
    const options = selected() === item ? state.configOptions : entry?.session?.configOptions;
    return sessionCreationSettings(entry?.settings, {
      ...liveSettingPatch(work),
      trustAllTools: item.settings.trustAllTools,
      model: pending?.model || options?.find(option => option.id === 'model')?.currentValue || entry?.settings?.model || '',
      reasoningEffort: pending?.effort || effortOption(options)?.currentValue || entry?.settings?.reasoningEffort || '',
    });
  }
  function enqueue(item, data) {
    const version = (versions.get(item.id) || 0) + 1;
    versions.set(item.id, version);
    pendingWrites.add(item.id);
    const job = (writes.get(item.id) || Promise.resolve()).catch(() => {}).then(async () => {
      const result = await api(`/api/instances/${item.id}/session-defaults`, 'PATCH', data);
      if (versions.get(item.id) === version) { Object.assign(item, result); pendingWrites.delete(item.id); render(); }
    });
    writes.set(item.id, job);
    return job;
  }
  function remember(patch) {
    const item = selected();
    if (!item) return Promise.resolve();
    const settings = sessionCreationSettings(snapshot(item), patch);
    item.settings = settings; item.settingsSource = 'remembered'; render();
    return enqueue(item, { sessionId: item.sessionId || undefined, settings });
  }
  async function reset() {
    const item = selected();
    if (item) await enqueue(item, { reset: true });
  }
  async function flush(item) { await writes.get(item?.id); }
  async function refresh(item) {
    if (!item) return;
    await flush(item);
    const result = await api(`/api/instances/${item.id}/session-defaults`);
    accept(item, result);
  }
  function accept(item, result) { if (!pendingWrites.has(item.id)) { Object.assign(item, result); render(); } }
  function applyThreshold(provider, value, revision = 0) {
    for (const item of state.instances) {
      if (item.provider !== provider || revision < (item.thresholdRevision ?? 0)) continue;
      item.cliThreshold = value;
      item.thresholdRevision = revision;
    }
    if (selected()?.provider === provider) render();
  }
  async function saveThreshold(provider, threshold) {
    const { settings } = await api('/api/settings', 'PATCH', { tools: { [provider]: { threshold } } });
    applyThreshold(provider, settings.tools[provider].threshold, settings.tools[provider].thresholdRevision);
  }
  return { applyThreshold, saveThreshold, remember, reset, flush, refresh, accept };
}

export function bindDefaultsReset(button, defaults, renderUsage) {
  button.onclick = async () => {
    button.disabled = true;
    try { await defaults.reset(); }
    catch (error) { toast(error, { prefix: '重置失败：', suffix: '' }); }
    finally { renderUsage(); }
  };
}
