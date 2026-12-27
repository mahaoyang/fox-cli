import { ApplicationError } from '../../../shared/contracts/errors.js';
import { liveSettingPatch, sessionWorkSettings } from '../../../shared/policies/settings.js';
import { effortOption } from '../../../shared/policies/reasoning.js';
import { copySettings } from '../../domain/creation-settings.mjs';
import { resetInjectedMounts } from '../../domain/session-mounts.mjs';
import { conversationMetadata } from '../../domain/conversation-record.mjs';
import { handoffHistory } from './handoff.mjs';
import { randomUUID } from 'node:crypto';

export function createSessionService({ newWorkspace, normalizeDirectory, ensureWorkspace, discardEmptyWorkspace, lifecycle, startAcp, providerSessions, conversations, sessions, sessionRegistry, saveSessionRegistry, rememberSession, saveConversations, publish, saveProfile = () => {}, getDefaultTools = () => [], stopReply = async () => {}, hasRetainedBackground = () => false }) {
  function scope(id, sid, reset) {
    const entry = conversations.get(id)?.get(sid);
    if (!entry || entry.archivedAt) throw new ApplicationError('当前会话不存在，请刷新后重试', { status: 404, code: 'not_found' });
    if (reset || !entry.handoffGroup) return [[id, entry]];
    return [...conversations].flatMap(([profileId, rows]) =>
      [...rows.values()].filter(row => row.handoffGroup === entry.handoffGroup).map(row => [profileId, row]));
  }

  function clearPreview(id, sid, reset) {
    const branches = scope(id, sid, reset);
    return {
      branches: branches.length,
      sessions: branches.map(([profileId, entry]) => `${profileId}:${entry.sessionId}`).sort(),
      queued: branches.reduce((count, [, entry]) => count + (entry.workState?.queue?.length || 0), 0),
      running: branches.filter(([profileId, entry]) => lifecycle.sessionBusy(profileId, entry.sessionId)).length,
    };
  }

  async function create(item, data, { clear = false, reset = false, sessionId } = {}) {
    const id = item.id, action = clear ? 'clear' : 'sessions';
    const previousId = clear ? sessionId || sessions.get(id) : undefined;
    const sourceId = Object.hasOwn(data, 'sourceSessionId') ? data.sourceSessionId : sessions.get(id);
    const sourceMounts = conversations.get(id)?.get(sourceId)?.workState?.mounts;
    const draftMounts = !sourceId ? item.workState?.mounts : null;
    const selectedTools = !clear && !draftMounts
      ? sourceMounts?.selectedTools ?? getDefaultTools()
      : [];
    const initialMounts = resetInjectedMounts(draftMounts ?? (
      selectedTools.length || Array.isArray(sourceMounts?.selectedTools) ? { selectedTools } : null
    ));
    const members = clear ? scope(id, previousId, reset) : [];
    const lockedProfiles = new Map();
    for (const [profileId, entry] of members) {
      lockedProfiles.set(profileId, lockedProfiles.has(profileId) ? undefined : entry.sessionId);
    }
    const group = conversations.get(id)?.get(previousId)?.handoffGroup;
    const createEntry = async () => {
      const previous = conversations.get(id)?.get(previousId);
      if (clear) {
        const current = scope(id, previousId, reset);
        if (previous.handoffGroup !== group || current.length !== members.length ||
            current.some(([profileId, entry]) => !members.some(([owner, old]) => owner === profileId && old === entry))) {
          throw new ApplicationError('会话分支已变化，请重新确认清空范围', { status: 409, code: 'clear_scope_changed' });
        }
        if (data.preview) {
          const affected = clearPreview(id, previousId, reset);
          if (JSON.stringify(affected.sessions) !== JSON.stringify(data.preview.sessions) || affected.running > data.preview.running || affected.queued > data.preview.queued) {
            throw new ApplicationError('回复或队列状态已变化，请重新确认', { status: 409, code: 'clear_scope_changed' });
          }
        }
      }
      await startAcp(item);
      // Clearing starts a continuation in the same workspace with the session's
      // settings; the profile template applies only to independently new sessions.
      const inheritedSettings = action === 'clear' && previous ? copySettings(item.settings, {
        ...previous.settings,
        ...(typeof previous.trustAllTools === 'boolean' ? { trustAllTools: previous.trustAllTools } : {}),
        ...liveSettingPatch(previous.workState),
      }) : item.settings;
      const sessionSettings = copySettings(inheritedSettings, { ...data.settings, ...(typeof data.trustAllTools === 'boolean' ? { trustAllTools: data.trustAllTools } : {}) });
      // Only an explicit model needs the external catalog before session/new.
      // Default-model creation can proceed while catalog discovery runs.
      await providerSessions.prepareCreate(item, sessionSettings.model);
      const requestedCwd = action === 'clear' ? previous?.cwd || item.cwd : data.cwd;
      const automatic = !String(requestedCwd || '').trim();
      const cwd = automatic ? newWorkspace() : normalizeDirectory(requestedCwd);
      if (!ensureWorkspace(cwd, { create: automatic })) throw new ApplicationError('工作目录不存在', { status: 400, code: 'invalid_input' });
      let created;
      try { created = await providerSessions.create(item, cwd, sessionSettings); }
      catch (error) { if (automatic) discardEmptyWorkspace(cwd); throw error; }
      try {
        await providerSessions.applyCreationSettings(id, created, sessionSettings);
        if (clear) {
          const stopped = await Promise.allSettled(members.map(([profileId, entry]) => stopReply(profileId, entry.sessionId)));
          const failure = stopped.find(result => result.status === 'rejected');
          if (failure) throw failure.reason;
        }
      } catch (error) {
        await lifecycle.closeRuntime(id, created).catch(() => {});
        throw error;
      }
      sessionSettings.model = created.configOptions?.find(o => o.id === 'model')?.currentValue || '';
      sessionSettings.reasoningEffort = effortOption(created.configOptions)?.currentValue || '';
      // A workspace can own multiple conversations (/clear keeps the same cwd).
      if (!clear) {
        const registry = sessionRegistry();
        registry[created.sessionId] = cwd;
        saveSessionRegistry(registry);
      }
      const inheritedMounts = clear ? resetInjectedMounts(previous.workState?.mounts) : initialMounts;
      const entry = {
        source: clear && previous.source === 'imported' ? 'imported' : 'project',
        settings: sessionSettings,
        workState: { ...sessionWorkSettings(sessionSettings), ...(inheritedMounts ? { mounts: inheritedMounts } : {}) },
        trustAllTools: sessionSettings.trustAllTools,
      };
      if (!clear && draftMounts && item.workState?.mounts === draftMounts) {
        delete item.workState.mounts;
        saveProfile();
      }
      if (clear) {
        entry.title = previous.title;
        if (previous.tagIds) entry.tagIds = previous.tagIds;
        if (previous.description) entry.description = previous.description;
        if (previous.mainBot) entry.mainBot = true;
        entry.handoffGroup = group;
        if (group) entry.handoffBackground = reset && previous.handoffBackground === true;
        entry.workState.draft = previous.workState?.draft || '';
        if (previous.workState?.annotations?.length) entry.workState.annotations = previous.workState.annotations;
        const origins = new Map();
        for (const [profileId, old] of members) {
          for (const owner of [{ profileId, sessionId: old.sessionId }, ...(old.backgroundTaskOrigins || [])]) {
            origins.set(`${owner.profileId}:${owner.sessionId}`, owner);
          }
        }
        const retained = [...origins.values()].filter(owner => hasRetainedBackground(owner.profileId, owner.sessionId));
        if (retained.length) entry.backgroundTaskOrigins = retained;
        if (reset) {
          const { identified } = handoffHistory(previous.events, previous, `${id}:${previousId}`, item.provider);
          entry.events = identified.map(packet => ({ ...packet, sessionId: created.sessionId, historyOnly: true }));
          entry.files = previous.files;
          entry.handoffPending = previous.handoffPending;
          if (previous.handoffPending) entry.handoffCheckpoint = previous.handoffCheckpoint;
          entry.workState.queue = previous.workState?.queue || [];
          entry.workState.queueEnabled = false;
        } else if (previous.files) {
          const draft = JSON.stringify(entry.workState);
          const references = Object.entries(previous.files).filter(([token]) => draft.includes(JSON.stringify(token).slice(1, -1)));
          if (references.length) entry.files = Object.fromEntries(references);
        }
        const previousSelection = sessions.get(id);
        const replacement = Object.assign(rememberSession(id, created, { notify: false }), entry);
        const retired = await lifecycle.commitCleared(id, replacement, members, previousSelection);
        return { retired, result: { sessionId: created.sessionId, session: created,
          entry: conversationMetadata(replacement), previousSessionId: previousId,
          removed: members.map(([profileId, old]) => ({ profileId, sessionId: old.sessionId })),
        } };
      }
      const createdEntry = Object.assign(rememberSession(id, created, { folder: automatic ? undefined : cwd }), entry);
      await saveConversations();
      publish(id, 'status', { status: 'running', sessionId: created.sessionId, session: created });
      return { sessionId: created.sessionId, session: created, entry: createdEntry };
    };
    if (!clear) return lifecycle.exclusive(id, createEntry, { allowBusy: true, sessionId: `@create:${randomUUID()}` });
    const locked = [...lockedProfiles.keys()].sort().reduceRight((next, profileId) =>
      () => lifecycle.exclusive(profileId, next, { allowBusy: true, sessionId: lockedProfiles.get(profileId) }), createEntry);
    const { retired, result } = await locked();
    publish(id, 'session-created', result);
    retired();
    return result;
  }
  return { create, clearPreview };
}
