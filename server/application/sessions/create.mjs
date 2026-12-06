import { ApplicationError } from '../../../shared/contracts/errors.js';
import { liveSettingPatch, sessionWorkSettings } from '../../../shared/policies/settings.js';
import { effortOption, effortChoices } from '../../../shared/policies/reasoning.js';
import { normalizeDirectory } from '../../../shared/paths.mjs';
import { copySettings } from '../../domain/creation-settings.mjs';
import { resetInjectedMounts } from '../../domain/session-mounts.mjs';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

export function createSessionService({ newWorkspace, lifecycle, startAcp, kiroModelRefreshes, conversations, sessions, kiroModels, rpc, sessionRegistry, saveSessionRegistry, rememberSession, saveConversations, publish }) {
  async function create(item, data, { clear = false, sessionId } = {}) {
    const id = item.id, action = clear ? 'clear' : 'sessions';
    const previousId = clear ? sessionId || sessions.get(id) : undefined;
    return await lifecycle.exclusive(id, async () => {
        await startAcp(item);
        const previous = conversations.get(id)?.get(previousId);
        if (clear && !previous) throw new ApplicationError('当前会话不存在，请刷新后重试', { status: 404, code: 'not_found' });
        // Clearing starts a continuation in the same workspace with the session's
        // settings; the profile template applies only to independently new sessions.
        const inheritedSettings = action === 'clear' && previous ? copySettings(item.settings, {
          ...previous.settings,
          ...(typeof previous.trustAllTools === 'boolean' ? { trustAllTools: previous.trustAllTools } : {}),
          ...liveSettingPatch(previous.workState),
          ...(Number.isInteger(previous.workState?.threshold) ? { threshold: previous.workState.threshold } : {}),
        }) : item.settings;
        const sessionSettings = copySettings(inheritedSettings, { ...data.settings, ...(typeof data.trustAllTools === 'boolean' ? { trustAllTools: data.trustAllTools } : {}) });
        // Only an explicit model needs the external catalog before session/new.
        // Default-model creation can proceed while catalog discovery runs.
        if ((!item.provider || item.provider === 'kiro') && !item.simulation && sessionSettings.model) await kiroModelRefreshes.get(id);
        const requestedCwd = action === 'clear' ? previous?.cwd || item.cwd : data.cwd;
        const automatic = !String(requestedCwd || '').trim();
        const cwd = automatic ? newWorkspace() : normalizeDirectory(requestedCwd);
        if (automatic) fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
        if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new ApplicationError('工作目录不存在', { status: 400, code: 'invalid_input' });
        if (action === 'clear' && previous) await lifecycle.closeRuntime(id, previous);
        let created;
        try { created = { ...await rpc(id, 'session/new', { cwd, model: ['codex', 'deepseek', 'ccr', 'claude'].includes(item.provider) ? sessionSettings.model || undefined : undefined, reasoningEffort: sessionSettings.reasoningEffort || undefined, mcpServers: [], ...(sessionSettings.trustAllTools ? { _meta: { kiro: { policyPreset: ['allow-all'], ...(item.provider !== 'codex' && kiroModels.get(id)?.configOptions?.find(o => o.id === 'model')?.options?.some(o => o.value === sessionSettings.model) ? { modelId: sessionSettings.model } : {}) } } } : (item.provider !== 'codex' && kiroModels.get(id)?.configOptions?.find(o => o.id === 'model')?.options?.some(o => o.value === sessionSettings.model) ? { _meta: { kiro: { modelId: sessionSettings.model } } } : {})) }), cwd }; }
        catch (error) { if (automatic) { try { fs.rmdirSync(cwd); } catch {} } throw error; }
        const modelOption = created.configOptions?.find(o => o.id === 'model');
        if (sessionSettings.model && modelOption && (modelOption.options || []).flatMap(o => o.options || [o]).some(o => o.value === sessionSettings.model) && modelOption.currentValue !== sessionSettings.model) {
          const result = await rpc(id, 'session/set_config_option', { sessionId: created.sessionId, configId: 'model', value: sessionSettings.model });
          if (result.configOptions) created.configOptions = result.configOptions;
        }
        sessionSettings.model = created.configOptions?.find(o => o.id === 'model')?.currentValue || '';
        const depth = effortOption(created.configOptions);
        if (sessionSettings.reasoningEffort && depth && effortChoices(depth).some(o => o.value === sessionSettings.reasoningEffort) && depth.currentValue !== sessionSettings.reasoningEffort) {
          const result = await rpc(id, 'session/set_config_option', { sessionId: created.sessionId, configId: depth.id, value: sessionSettings.reasoningEffort });
          if (result.configOptions) created.configOptions = result.configOptions;
        }
        sessionSettings.reasoningEffort = effortOption(created.configOptions)?.currentValue || '';
        // A workspace can own multiple conversations (/clear keeps the same cwd).
        { const registry = sessionRegistry(); registry[created.sessionId] = cwd; saveSessionRegistry(registry); }
        const entry = rememberSession(id, created, { notify: !clear }); entry.source = previous?.source === 'imported' && action === 'clear' ? 'imported' : 'project';
        // Clearing really clears: the old conversation is deleted (not archived) and the new one takes its title.
        let retirement = {};
        if (action === 'clear' && previous) { entry.title = previous.title || entry.title; retirement = await lifecycle.retireTransferred(id, previous, { keepCwd: true }); }
        const inheritedMounts = action === 'clear' && previous
          ? resetInjectedMounts(previous.workState?.mounts)
          : resetInjectedMounts(item.workState?.mounts);
        if (action !== 'clear' && item.workState?.mounts) delete item.workState.mounts;
        entry.settings = sessionSettings;
        entry.workState = { ...sessionWorkSettings(sessionSettings), ...(inheritedMounts ? { mounts: inheritedMounts } : {}) };
        entry.trustAllTools = sessionSettings.trustAllTools;
        await saveConversations(); publish(id, 'status', { status: 'running', sessionId: created.sessionId, session: created }); return { sessionId: created.sessionId, session: created, entry, ...retirement }; }, { allowBusy: action === 'sessions', sessionId: previousId || `@create:${randomUUID()}` });
  }
  return { create };
}
