import { normalizeAnnotations } from '../../../shared/contracts/annotation-drafts.js';
import { mergeQueue, reservedQueueIds } from '../../../shared/policies/queue.js';
import { liveSettingPatch } from '../../../shared/policies/settings.js';
import { actionResult } from '../result.mjs';
import { copySettings } from '../../domain/creation-settings.mjs';
import { normalizeMountsPatch } from '../../domain/session-mounts.mjs';
import { applyComposerDraft, linkedSessionMembers } from '../../domain/conversation-draft.mjs';

export function createSessionEditActions({ mountContexts, save, lifecycle, conversations, instances, saveConversations, sanitize, publish, queueService }) {
  return async ({ operation: command, input = {}, id, item }) => {
      if (command === 'session-title') {
        const data = input, entry = conversations.get(id)?.get(data.sessionId);
        if (!entry) return actionResult(404, { error: '会话不存在' });
        const title = typeof data.title === 'string' ? data.title.trim() : '';
        if (!title || title.length > 80) return actionResult(400, { error: '名称需为 1–80 个字符' });
        const changedProfiles = new Set([id]);
        entry.title = title;
        for (const [profileId, member] of linkedSessionMembers(conversations, entry.handoffGroup)) {
          member.title = title;
          changedProfiles.add(profileId);
        }
        await saveConversations();
        for (const profileId of changedProfiles) {
          const profile = instances.get(profileId);
          if (profile) publish(profileId, 'conversations', sanitize(profile));
        }
        return actionResult(200, { title });
      }

      if (command === 'work-state') {
        const { sessionId, value } = input;
        if (sessionId === '@new' ? lifecycle.isProfileLocked(id) : lifecycle.isLocked(id, sessionId)) return actionResult(409, { error: '会话正在处理，请稍后重试' });
        const target = sessionId === '@new' ? item : conversations.get(id)?.get(sessionId);
        if (!target) return actionResult(404, { error: '会话不存在' });
        if (!value || typeof value !== 'object' || Array.isArray(value)) return actionResult(400, { error: '状态格式错误' });
        const clean = {};
        if (value.annotationSubmission === null) clean.annotationSubmission = null;
        else if (value.annotationSubmission && typeof value.annotationSubmission.id === 'string' && typeof value.annotationSubmission.body === 'string' && Array.isArray(value.annotationSubmission.items))
          clean.annotationSubmission = { id: value.annotationSubmission.id.slice(0, 100), body: value.annotationSubmission.body.slice(0, 200000), items: normalizeAnnotations(value.annotationSubmission.items) };
        if (Array.isArray(value.annotations)) clean.annotations = normalizeAnnotations(value.annotations);
        if (typeof value.draft === 'string') clean.draft = value.draft.slice(0, 200000);
        if (Array.isArray(value.queue)) {
          const normalize = entries => entries.slice(0, 500).filter(e => e && typeof e.id === 'string' && typeof e.text === 'string').map(({ editing, batchIds, ...entry }) => ({ ...entry, text: entry.text.slice(0, 200000) }));
          const desired = normalize(value.queue);
          clean.queue = Array.isArray(value.queueBase)
            ? mergeQueue(normalize(value.queueBase), desired, target.workState?.queue, target.workState?.queueConsumed)
            : desired.filter(entry => !target.workState?.queueConsumed?.includes(entry.id));
          // The consumer owns its reservation; stale client saves cannot put it
          // back into pending work, edit it, or move it behind a new compaction.
          const reserved = new Set(reservedQueueIds(target.workState));
          clean.queue = clean.queue.filter(entry => !reserved.has(entry.id)).slice(0, 500);
        }
        // @new owns content only; its controls preview the current profile template.
        if (sessionId !== '@new') Object.assign(clean, liveSettingPatch(value));
        if (typeof value.compactionBlocked === 'boolean') clean.compactionBlocked = value.compactionBlocked;
        if (value.pendingModelOptions === null) clean.pendingModelOptions = null;
        else if (value.pendingModelOptions && typeof value.pendingModelOptions === 'object' && !Array.isArray(value.pendingModelOptions)) {
          const pending = value.pendingModelOptions;
          clean.pendingModelOptions = {};
          if (typeof pending.model === 'string' && pending.model.length <= 256) clean.pendingModelOptions.model = pending.model;
          if (typeof pending.speed === 'string' && pending.speed.length <= 40) clean.pendingModelOptions.speed = pending.speed;
          if (typeof pending.effortId === 'string' && pending.effortId.length <= 256 && typeof pending.effort === 'string' && pending.effort.length <= 256) {
            clean.pendingModelOptions.effortId = pending.effortId; clean.pendingModelOptions.effort = pending.effort;
          }
        }
        if (value.mounts && typeof value.mounts === 'object' && !Array.isArray(value.mounts)) {
          clean.mounts = normalizeMountsPatch(value.mounts, target.workState?.mounts, mountContexts);
        }
        target.workState = { ...target.workState, ...clean, revision: (target.workState?.revision || 0) + 1 };
        const changedProfiles = new Set();
        if (target.handoffGroup && ('draft' in clean || 'annotations' in clean)) {
          const draft = {};
          if ('draft' in clean) draft.draft = clean.draft;
          if ('annotations' in clean) draft.annotations = clean.annotations;
          for (const [profileId, entry] of linkedSessionMembers(conversations, target.handoffGroup)) {
            if (entry !== target && applyComposerDraft(entry, draft)) changedProfiles.add(profileId);
          }
          if (changedProfiles.size) changedProfiles.add(id);
        }
        if (sessionId !== '@new') target.settings = copySettings(target.settings, liveSettingPatch(clean));
        if (sessionId === '@new') save(); else await saveConversations();
        for (const profileId of changedProfiles) {
          const profile = instances.get(profileId);
          if (profile) publish(profileId, 'conversations', sanitize(profile));
        }
        if (sessionId !== '@new' && Array.isArray(value.queue)) queueService?.workChanged(id, sessionId);
        return actionResult(200, { ok: true, workState: target.workState });
      }

  };
}
