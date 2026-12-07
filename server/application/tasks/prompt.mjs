import path from 'node:path';
import { hasPendingAttachments } from '../../../shared/contracts/pending-attachment.js';
import { appendHistory, editHistory } from '../../domain/history.mjs';
import { TRANSFER_PROTOCOL_VERSION, transferHistoryBlocks } from '../../../shared/contracts/session-transfer.js';
import { buildTransferContext, preparePendingTransfer } from '../sessions/transfer-context.mjs';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { lastContextKey, readMounts } from '../../domain/session-mounts.mjs';

function formatToolLabel(tool) {
  const display = String(tool?.displayName || '').trim();
  const raw = String(tool?.name || '').trim();
  const base = tool?.path ? path.basename(tool.path) : '';
  const secondary = [raw, base].find(v => v && v.toLowerCase() !== display.toLowerCase()) || '';
  if (display && secondary) return `${display} (${secondary})`;
  return display || raw || base || 'tool';
}

export function createPromptService({ transferReferences, runner, promptBlocks, conversations, lifecycle, initializations, reconnectSession, rpc, saveConversations, checkpointConversations = saveConversations, cancellingPrompts, publish, listTools = () => [], mountContexts = new Map() }) {
  async function resolveMountBlocks(entry) {
    const rawMounts = entry.workState?.mounts;
    if (!rawMounts || typeof rawMounts !== 'object') return { blocks: [], commit: () => {} };
    const mountsResetEpoch = entry._mountsResetEpoch || 0;
    const mounts = readMounts(rawMounts);
    const selectedSet = new Set(mounts.selectedTools);
    const injectedSet = new Set(mounts.injectedTools);
    const needCatalog = selectedSet.size > 0 || injectedSet.size > 0;
    const catalog = needCatalog ? await Promise.resolve().then(listTools).catch(() => []) : [];
    const byId = new Map(catalog.map(t => [t.id, t]));
    const blocks = [];
    const nextInjectedTools = new Set(injectedSet);

    const toInject = mounts.selectedTools
      .filter(id => !injectedSet.has(id))
      .map(id => byId.get(id))
      .filter(t => t && t.exists);
    if (toInject.length) {
      for (const t of toInject) nextInjectedTools.add(t.id);
      const lines = toInject.map(t => {
        const contract = t.contractPath ? `（先阅读契约：${t.contractPath}）` : '';
        const desc = t.description ? ` — ${t.description}` : '';
        return `- ${formatToolLabel(t)}: ${t.path}${contract}${desc}`;
      });
      blocks.push(`[本会话按需挂载的本地工具]\n${lines.join('\n')}`);
    }

    const toRemove = mounts.injectedTools.filter(id => !selectedSet.has(id));
    if (toRemove.length) {
      for (const id of toRemove) nextInjectedTools.delete(id);
      const names = toRemove.map(id => {
        const found = byId.get(id);
        return found ? formatToolLabel(found) : id;
      });
      blocks.push(`[本会话已取消挂载的本地工具：${names.join('、')}（后续请勿再默认使用）]`);
    }

    const nextInjectedContexts = { ...mounts.injectedContexts };
    for (const [id, adapter] of mountContexts) {
      const context = mounts.contexts[id] ?? null;
      try {
        const signature = adapter.signature(context, mounts.injectedContexts[id]);
        if (signature === (mounts.injectedContexts[id] || '')) continue;
        const block = await adapter.describe(context, mounts.injectedContexts[id] || lastContextKey(entry.events, id));
        if (!block) continue;
        if (signature) nextInjectedContexts[id] = signature;
        else delete nextInjectedContexts[id];
        blocks.push(block);
      } catch (error) {
        // Optional context remains eligible for retry on a future submission.
        console.error(`Cannot describe session context ${id}:`, error?.message || String(error));
      }
    }

    if (!blocks.length) return { blocks: [], commit: () => {} };
    return {
      blocks: [{ type: 'text', text: `<session_capabilities>\n以下是 Fox 提供的当前会话能力与配置。请直接回应本轮用户消息，仅在任务需要时使用这些能力。\n${blocks.join('\n\n')}\n</session_capabilities>` }],
      commit: () => {
        if ((entry._mountsResetEpoch || 0) !== mountsResetEpoch) return;
        entry.workState ||= {};
        entry.workState.mounts = {
          ...readMounts(entry.workState.mounts),
          injectedTools: [...nextInjectedTools],
          injectedContexts: nextInjectedContexts,
        };
      },
    };
  }

  function contextChanges(entry) {
    const mounts = readMounts(entry.workState?.mounts);
    return [...mountContexts].flatMap(([contextId, adapter]) => {
      const note = adapter.note?.(mounts.contexts[contextId] ?? null, lastContextKey(entry.events, contextId));
      return note ? [{ contextId, ...note }] : [];
    });
  }

  function markContexts(id, sessionId, entry, message, notes) {
    if (!message || !notes.length) return;
    editHistory(entry, () => { message.update._meta = { ...message.update._meta, foxContextNotes: notes }; });
    publish(id, 'acp-update', { sessionId, update: { sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'context_note', text: notes.map(note => note.text).join('，') } } } });
  }

  function start(item, sessionId, data) {
    const id = item.id, entry = conversations.get(id)?.get(sessionId), content = String(data.text || '').trim();
    if (!sessionId) throw new ApplicationError('请先创建会话');
    if (hasPendingAttachments(content)) throw new ApplicationError('附件尚未就绪，请重新上传后发送', { code: 'attachment_not_ready', status: 409 });
    if (!content) throw new ApplicationError('请输入内容', { code: 'invalid_input', status: 400 });
    if (!entry || entry.archivedAt) throw new ApplicationError('会话已关闭或不存在，请重新选择会话', { code: 'session_unavailable' });
    if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('会话正在切换或管理操作中，请稍后重试', { code: 'session_busy' });
    return runner.start(id, sessionId, 'prompt', async () => {
      try {
        if (entry.disconnected) {
          try { await reconnectSession(id, entry); }
          catch (error) { if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' }; throw error; }
        }
        if (entry.continuation) {
          const references = await transferReferences(entry);
          preparePendingTransfer(entry, references);
          const plan = buildTransferContext({ ...entry, transferReferences: references });
          Object.assign(entry, { continuation: plan.context, continuationVersion: TRANSFER_PROTOCOL_VERSION, transferSeed: plan.seed, transferReferences: references, transferContextInfo: plan.info });
        }
        const capabilities = { ...(initializations.get(id)?.agentCapabilities?.promptCapabilities || { image: false }), provider: item.provider };
        const mountResolution = await resolveMountBlocks(entry);
        const blocks = await promptBlocks(content, entry, capabilities);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const queueCommandId = data.queueCommandId;
        const priorPacket = queueCommandId && entry.events?.some(event => event.update?._meta?.foxQueueCommandId === queueCommandId);
        if (!priorPacket) {
          const packet = { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: content }, ...(queueCommandId ? { _meta: { foxQueueCommandId: queueCommandId } } : {}) } };
          appendHistory(entry, packet);
          publish(id, 'acp-update', packet);
        }
        const notes = contextChanges(entry);
        const message = entry.events?.findLast(event => event.update?.sessionUpdate === 'user_message_chunk');
        entry.lastActivityAt = new Date().toISOString();
        const context = transferHistoryBlocks(entry);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const result = await rpc(id, 'session/prompt', { sessionId, prompt: [...context, ...mountResolution.blocks, ...blocks], ...(item.simulation ? { queued: data.queued === true } : {}) });
        if (result?.stopReason !== 'cancelled') {
          mountResolution.commit();
          markContexts(id, sessionId, entry, message, notes);
          delete entry.continuation;
        }
        // ACP prompt has no separate acceptance acknowledgement. Consume queued
        // work after a successful response. The queue consumer records errors
        // separately and advances without automatically repeating a failed item.
        data.onAccepted?.();
        return result;
      } finally {
        cancellingPrompts.delete(`${id}:${sessionId}`);
        checkpointConversations();
      }
    }, data.requestId ? { taskId: data.requestId } : {});
  }
  return { start };
}
