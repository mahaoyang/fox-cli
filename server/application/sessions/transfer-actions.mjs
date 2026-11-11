import { TRANSFER_PROTOCOL_VERSION } from '../../../shared/contracts/session-transfer.js';
import { transferReferences, referenceFormatter } from './transfer-references.mjs';
import { contentText } from '../../../shared/policies/content.js';
import { transferSettings, applyTransferSettings, transferredWorkState } from './transfer-settings.mjs';
import { transferContextPlan, moveTransferFiles } from './transfer-files.mjs';
import { actionResult } from '../result.mjs';
import fs from 'node:fs';
import path from 'node:path';

export function createSessionTransferActions({ conversationState, DATA, instances, instanceHome, lifecycle, conversations, sessions, saveConversations, sanitize, startAcp, kiroModelRefreshes, kiroModels, rpc, hasActivePrompt, publish, rememberSession, sessionRegistry, saveSessionRegistry }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'transfer') {
        const data = input, target = instances.get(data.targetId);
        if (!target || target.archived || target.id === id) throw new Error('请选择另一份可用配置');
        // Session-level: only the migrating session must be idle. Other sessions of either account keep running.
        const lockSource = fn => lifecycle.exclusive(id, fn, { sessionId: data.sessionId });
        const lockTarget = fn => lifecycle.exclusive(target.id, fn, { allowBusy: true });
        const [first, second] = id < target.id ? [lockSource, lockTarget] : [lockTarget, lockSource];
        return await first(() => second(async () => {
          const original = conversations.get(id)?.get(data.sessionId);
          if (!original || original.archivedAt) throw new Error('当前会话不可迁移');
          await startAcp(target);
          if ((!target.provider || target.provider === 'kiro') && !target.simulation) await kiroModelRefreshes.get(target.id);
          let settings = transferSettings(item, target, original);
          const cwd = original.cwd;
          let created, entry, transfer, committed = false;
          try {
            if (hasActivePrompt(id, data.sessionId)) throw new Error('请先停止回复，再迁移会话');
            await lifecycle.closeRuntime(id, original);
            transfer = await moveTransferFiles(original, DATA);
            created = { ...await rpc(target.id, 'session/new', { cwd, model: ['codex', 'deepseek'].includes(target.provider) ? target.settings.model || undefined : undefined, mcpServers: [], ...(target.provider === 'factory' ? {} : { _meta: { kiro: { ...(settings.trustAllTools ? { policyPreset: ['allow-all'] } : {}), ...(target.provider !== 'codex' && kiroModels.get(target.id)?.configOptions?.find(o => o.id === 'model')?.options?.some(o => o.value === target.settings.model) ? { modelId: target.settings.model } : {}) } } }) }), cwd };
            const files = await transfer.finalize(created.sessionId);
            settings = await applyTransferSettings(created, settings, target.settings, (configId, value) => rpc(target.id, 'session/set_config_option', { sessionId: created.sessionId, configId, value }));
            const references = await transferReferences(original, files, cwd);
            const formatter = referenceFormatter(references);
            const contextPlan = await transferContextPlan(original, instanceHome(id), item.provider, references);
            entry = rememberSession(target.id, created);
            Object.assign(entry, { source: original.source === 'imported' ? 'imported' : 'project', title: original.title, settings, trustAllTools: settings.trustAllTools, files,
              events: structuredClone(original.events).map(event => ({ ...event, ...((event.update || event).sessionUpdate === 'user_message_chunk' ? { historyText: formatter.format(contentText((event.update || event).content)).text } : {}), historyOnly: true, historyOrigin: event.historyOrigin || `${id}:${original.sessionId}`, historyProvider: event.historyProvider || item.provider, sessionId: created.sessionId })),
              workState: transferredWorkState(original.workState, settings, text => formatter.format(text).text),
              transferReferences: references, transferSeed: contextPlan.seed,
              continuation: contextPlan.context, continuationVersion: TRANSFER_PROTOCOL_VERSION, transferContextInfo: contextPlan.info, transferHops: (original.transferHops || 0) + 1, transferredFrom: { provider: item.provider, cwd: original.cwd } });
            const registry = sessionRegistry(); registry[created.sessionId] = cwd; saveSessionRegistry(registry);
            await saveConversations(); committed = true;
            await lifecycle.retireTransferred(id, original);
            publish(target.id, 'conversations', sanitize(target));
            return actionResult( 200, { targetId: target.id, sessionId: created.sessionId });
          } catch (error) {
            if (!committed) {
              if (entry) conversationState.remove(target.id, entry.sessionId);
              await transfer?.rollback();
              if (created) fs.rmSync(path.join(DATA, 'attachments', encodeURIComponent(created.sessionId).replace(/\./g, '%2E')), { recursive: true, force: true });
            }
            throw error;
          }
        }));
      }

  };
}
