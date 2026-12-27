import { randomUUID } from 'node:crypto';
import { firstHandoffCheckpoint, handoffHistory } from './handoff.mjs';
import { sessionWorkSettings } from '../../../shared/policies/settings.js';
import { resetInjectedMounts } from '../../domain/session-mounts.mjs';
import { TRANSFER_PROTOCOL_VERSION } from '../../../shared/contracts/session-transfer.js';
import { referenceFormatter } from './transfer-references.mjs';
import { contentText } from '../../../shared/policies/content.js';
import { transferSettings, applyTransferSettings, transferredWorkState } from './transfer-settings.mjs';
import { moveTransferFiles } from './transfer-files.mjs';
import { actionResult } from '../result.mjs';
import { applyComposerDraft, composerDraft } from '../../domain/conversation-draft.mjs';

export function createSessionTransferActions({ transferReferences, transferContextPlan, conversationState, DATA, instances, instanceHome, lifecycle, conversations, sessions, saveConversations, sanitize, startAcp, providerSessions, hasActivePrompt, publish, rememberSession, sessionRegistry, saveSessionRegistry }) {
  return async ({ operation: command, input = {}, id, item }) => {
      if (command === 'transfer') {
        const data = input, target = instances.get(data.targetId);
        if (data.mode !== undefined && !['move', 'handoff'].includes(data.mode)) throw new Error('会话切换模式无效');
        if (!target || target.archived || target.id === id) throw new Error('请选择另一份可用配置');
        // Order both locks by profile ID. Check the exact target session after resolving a handoff.
        const lockSource = fn => lifecycle.exclusive(id, fn, { sessionId: data.sessionId });
        const lockTarget = fn => lifecycle.exclusive(target.id, fn, { allowBusy: true });
        const [first, second] = id < target.id ? [lockSource, lockTarget] : [lockTarget, lockSource];
        return await first(() => second(async () => {
          const original = conversations.get(id)?.get(data.sessionId);
          if (!original || original.archivedAt) throw new Error('当前会话不可切换');
          if (original.mainBot) throw new Error('请先取消主 Bot 身份再切换账号');
          if (data.mode === 'handoff') return handoff(item, original, target);
          if (original.handoffGroup) throw new Error('此会话已关联其他账号，请使用跨切');
          lifecycle.requireNoDurableTasks?.(id, data.sessionId);
          await startAcp(target);
          await providerSessions.prepareCreate(target, target.settings.model, { transfer: true });
          let settings = transferSettings(item, target, original);
          const cwd = original.cwd;
          const previousSelection = sessions.get(target.id);
          let created, entry, transfer, registered = false, committed = false;
          try {
            if (hasActivePrompt(id, data.sessionId)) throw new Error('请先停止回复，再迁移会话');
            await lifecycle.closeRuntime(id, original);
            transfer = await moveTransferFiles(original, DATA);
            created = await providerSessions.create(target, cwd, { model: target.settings.model, trustAllTools: settings.trustAllTools });
            const files = await transfer.finalize(created.sessionId);
            const targetSession = { sessionId: created.sessionId, session: created, settings, trustAllTools: settings.trustAllTools };
            settings = await applyTransferSettings(created, settings, target.settings, async (configId, value) => {
              const { result } = await providerSessions.setOption(target, targetSession, configId, value);
              return result;
            });
            const references = await transferReferences(original, files, cwd);
            const formatter = referenceFormatter(references);
            const contextPlan = await transferContextPlan(original, instanceHome(id), item.provider, references);
            entry = rememberSession(target.id, created, { notify: false });
            Object.assign(entry, { source: original.source === 'imported' ? 'imported' : 'project', title: original.title, description: original.description, tagIds: original.tagIds, settings, trustAllTools: settings.trustAllTools, files,
              backgroundTaskOrigins: original.backgroundTaskOrigins,
              events: structuredClone(original.events).map(event => ({ ...event, ...((event.update || event).sessionUpdate === 'user_message_chunk' ? { historyText: formatter.format(contentText((event.update || event).content)).text } : {}), historyOnly: true, historyOrigin: event.historyOrigin || `${id}:${original.sessionId}`, historyProvider: event.historyProvider || item.provider, sessionId: created.sessionId })),
              workState: transferredWorkState(original.workState, settings, text => formatter.format(text).text),
              transferReferences: references, transferSeed: contextPlan.seed,
              continuation: contextPlan.context, continuationVersion: TRANSFER_PROTOCOL_VERSION, transferContextInfo: contextPlan.info, transferHops: (original.transferHops || 0) + 1, transferredFrom: { provider: item.provider, cwd: original.cwd } });
            const registry = sessionRegistry(); registry[created.sessionId] = cwd; registered = true; saveSessionRegistry(registry);
            await saveConversations(); committed = true;
            await lifecycle.retireTransferred(id, original);
            publish(target.id, 'conversations', sanitize(target));
            return actionResult(200, { targetId: target.id, sessionId: created.sessionId });
          } catch (error) {
            if (!committed) {
              if (entry) {
                conversationState.remove(target.id, entry.sessionId);
                conversationState.select(target.id, previousSelection);
              }
              if (registered) {
                try {
                  const registry = sessionRegistry(); delete registry[created.sessionId]; saveSessionRegistry(registry);
                } catch (rollbackError) { console.error('无法撤销迁移目标的工作目录登记:', rollbackError.message); }
              }
              if (created) {
                try { await lifecycle.closeRuntime(target.id, entry || created); }
                catch (rollbackError) { console.error('无法关闭迁移失败的 CLI 会话:', rollbackError.message); }
              }
              await transfer?.rollback();
            }
            throw error;
          }
        }));
      }

  };
  async function handoff(source, original, target) {
    const group = original.handoffGroup || randomUUID();
    let entry = [...(conversations.get(target.id)?.values() || [])].find(row => row.handoffGroup === group);
    if (entry) lifecycle.requireIdle(target.id, entry.sessionId);
    const previousSelection = sessions.get(target.id);
    const previousGroup = original.handoffGroup;
    const previousBackground = original.handoffBackground;
    let created, previous, sourceEvents, registry, registryPath;
    try {
      if (!entry) {
        await startAcp(target);
        const settings = transferSettings(source, target, original);
        await providerSessions.prepareCreate(target, settings.model, { transfer: true });
        created = await providerSessions.create(target, original.cwd, { model: settings.model, trustAllTools: settings.trustAllTools });
        const targetSession = { sessionId: created.sessionId, session: created, settings, trustAllTools: settings.trustAllTools };
        const applied = await applyTransferSettings(created, settings, target.settings, async (configId, value) => {
          const { result } = await providerSessions.setOption(target, targetSession, configId, value);
          return result;
        });
        entry = rememberSession(target.id, created, { notify: false });
        entry.handoffCheckpoint = firstHandoffCheckpoint(original);
        const mounts = resetInjectedMounts(original.workState?.mounts);
        Object.assign(entry, {
          title: original.title, description: original.description, source: original.source === 'imported' ? 'imported' : 'project',
          settings: applied, trustAllTools: applied.trustAllTools,
          workState: { ...sessionWorkSettings(applied), ...(mounts ? { mounts } : {}) },
        });
        registry = sessionRegistry();
        registryPath = registry[created.sessionId];
        registry[created.sessionId] = original.cwd;
        saveSessionRegistry(registry);
      } else {
        const { events, files, workState, handoffPending, archivedAt, lastActivityAt, handoffBackground } = entry;
        previous = { tagIds: entry.tagIds, description: entry.description, events, files, workState, handoffPending, archivedAt, lastActivityAt, handoffBackground };
        delete entry.archivedAt;
      }
      const events = original.events;
      const { identified, incoming } = handoffHistory(events, entry, `${source.id}:${original.sessionId}`, source.provider);
      original.handoffGroup = entry.handoffGroup = group;
      applyComposerDraft(entry, composerDraft(original.workState));
      entry.description = original.description;
      entry.tagIds = original.tagIds;
      original.handoffBackground = true;
      entry.handoffBackground = false;
      if (identified !== events) {
        sourceEvents = events;
        original.events = identified;
      }
      if (incoming.length) {
        entry.events = [...entry.events, ...incoming];
        entry.handoffPending ||= incoming[0].handoffId;
        entry.files = { ...original.files, ...entry.files };
        entry.lastActivityAt = new Date().toISOString();
      }
      conversationState.select(target.id, entry.sessionId);
      await saveConversations();
    } catch (error) {
      if (previousGroup) original.handoffGroup = previousGroup;
      else delete original.handoffGroup;
      original.handoffBackground = previousBackground;
      if (sourceEvents) original.events = sourceEvents;
      if (previous) Object.assign(entry, previous);
      else if (entry) conversationState.remove(target.id, entry.sessionId);
      conversationState.select(target.id, previousSelection);
      if (registry) {
        if (registryPath === undefined) delete registry[created.sessionId];
        else registry[created.sessionId] = registryPath;
        try { saveSessionRegistry(registry); } catch (rollbackError) {
          console.error('无法恢复跨切前的工作目录登记:', rollbackError.message);
        }
      }
      if (created) {
        try { await lifecycle.closeRuntime(target.id, entry || created); } catch (rollbackError) {
          console.error('无法关闭跨切创建的 CLI 会话:', rollbackError.message);
        }
      }
      throw error;
    }
    const profiles = [sanitize(source), sanitize(target)];
    for (const profile of profiles) publish(profile.id, 'conversations', profile);
    return actionResult(200, { targetId: target.id, sessionId: entry.sessionId, profiles });
  }

}
