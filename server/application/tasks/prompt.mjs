import path from 'node:path';
import { hasPendingAttachments } from '../../../shared/contracts/pending-attachment.js';
import { appendHistory, editHistory } from '../../domain/history.mjs';
import { TRANSFER_PROTOCOL_VERSION, transferHistoryBlocks } from '../../../shared/contracts/session-transfer.js';
import { buildTransferContext, preparePendingTransfer } from '../sessions/transfer-context.mjs';
import { handoffPromptBlocks, handoffStart } from '../sessions/handoff.mjs';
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

export function createPromptService({ transferReferences, runner, promptBlocks, conversations, lifecycle, initializations, reconnectSession, rpc, saveConversations, checkpointConversations = saveConversations, cancellingPrompts, publish, listTools = () => [], mountContexts = new Map(), durableLaunch }) {
  async function resolveMountBlocks(entry) {
    const rawMounts = entry.workState?.mounts;
    if (!rawMounts || typeof rawMounts !== 'object') return { blocks: [], notes: [], commit: () => {} };
    const mountsResetEpoch = entry._mountsResetEpoch || 0;
    const mounts = readMounts(rawMounts);
    const selectedSet = new Set(mounts.selectedTools);
    const catalog = selectedSet.size || mounts.injectedTools.length
      ? await Promise.resolve().then(listTools).catch(() => [])
      : [];
    const byId = new Map(catalog.map(tool => [tool.id, tool]));
    const blocks = [], taskTools = new Map();
    const nextInjectedTools = new Set(mounts.injectedTools);

    // Delivery history tracks removals. Each request still needs the current
    // tool index because native agents can truncate or reload their own context.
    const toolLines = mounts.selectedTools.map(id => {
      const tool = byId.get(id);
      if (!tool?.exists) return `- ${tool ? formatToolLabel(tool) : id}：已选择，当前入口不可用`;
      nextInjectedTools.add(id);
      if (tool.contractPath) taskTools.set(id, formatToolLabel(tool));
      const contract = tool.contractPath ? `（入口：${tool.contractPath}）` : '';
      const desc = tool.description ? ` — ${tool.description.replace(/\s+/g, ' ').trim().slice(0, 160)}` : '';
      return `- ${formatToolLabel(tool)}: ${tool.path}${contract}${desc}`;
    });
    if (toolLines.length) blocks.push(`[本会话按需挂载的本地工具]\n${toolLines.join('\n')}`);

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
    const notes = [];
    for (const [id, adapter] of mountContexts) {
      const context = mounts.contexts[id] ?? null;
      try {
        const signature = adapter.signature(context, mounts.injectedContexts[id]);
        if (signature === (mounts.injectedContexts[id] || '')) continue;
        const previousContext = lastContextKey(entry.events, id);
        const block = await adapter.describe(context, mounts.injectedContexts[id] || previousContext);
        if (!block) continue;
        if (signature) nextInjectedContexts[id] = signature;
        else delete nextInjectedContexts[id];
        blocks.push(block);
        const note = adapter.note?.(context, previousContext);
        if (note) notes.push({ contextId: id, ...note });
      } catch (error) {
        // Optional context remains eligible for retry on a future submission.
        console.error(`Cannot describe session context ${id}:`, error?.message || String(error));
      }
    }

    if (!blocks.length) return { blocks: [], notes, commit: () => {} };
    return {
      notes, taskTools,
      blocks: [{ type: 'text', text: `<session_capabilities>\n以下是 Fox 提供的当前会话能力与配置。先判断本轮是否匹配已挂载工具的用途。匹配时，先阅读相关入口，再检查目录、给出方案或执行；核对旧项目、切换工作区和迁移规划也适用。历史会话的做法和当前工作目录仅供参考，请结合当前工具契约确定本轮流程。\n${blocks.join('\n\n')}\n</session_capabilities>` }],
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
      let launch;
      try {
        if (entry.disconnected) {
          try { await reconnectSession(id, entry); }
          catch (error) { if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' }; throw error; }
        }
        if (entry.continuation) {
          const references = await transferReferences(entry);
          preparePendingTransfer(entry, references);
          const start = handoffStart(entry);
          const events = start < 0 ? entry.events : entry.events.slice(0, start);
          const plan = buildTransferContext({ ...entry, events, transferReferences: references });
          Object.assign(entry, { continuation: plan.context, continuationVersion: TRANSFER_PROTOCOL_VERSION, transferSeed: plan.seed, transferReferences: references, transferContextInfo: plan.info });
        }
        const handoff = await handoffPromptBlocks(entry, transferReferences);
        const capabilities = { ...(initializations.get(id)?.agentCapabilities?.promptCapabilities || { image: false }), provider: item.provider };
        const mountResolution = await resolveMountBlocks(entry);
        const blocks = await promptBlocks(content, entry, capabilities);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const queueCommandId = data.queueCommandId;
        const priorPacket = queueCommandId && entry.events?.find(event => !event.historyOnly && event.update?._meta?.foxQueueCommandId === queueCommandId);
        let message = priorPacket;
        if (!message) {
          const packet = { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: content }, ...(queueCommandId ? { _meta: { foxQueueCommandId: queueCommandId } } : {}) } };
          message = packet;
          appendHistory(entry, packet);
          publish(id, 'acp-update', packet);
        }
        entry.lastActivityAt = new Date().toISOString();
        const context = transferHistoryBlocks(entry);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        if (durableLaunch && mountResolution.taskTools?.size) {
          try { launch = await durableLaunch.forPrompt(id, entry, mountResolution.taskTools); }
          catch (error) { console.error('Cannot prepare durable task launcher:', error.message); }
        }
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const launchBlocks = launch ? [{ type: 'text', text: launch.text }] : [];
        const result = await rpc(id, 'session/prompt', { sessionId, prompt: [...context, ...handoff, ...mountResolution.blocks, ...launchBlocks, ...blocks], ...(item.simulation ? { queued: data.queued === true } : {}) });
        if (result?.stopReason !== 'cancelled') {
          mountResolution.commit();
          markContexts(id, sessionId, entry, message, mountResolution.notes);
          delete entry.continuation;
          delete entry.handoffPending;
        }
        // The provider adapter reports foreground completion here. The queue
        // records failures separately and does not automatically repeat them.
        data.onAccepted?.();
        return result;
      } finally {
        launch?.dispose();
        cancellingPrompts.delete(`${id}:${sessionId}`);
        checkpointConversations();
      }
    }, data.requestId ? { taskId: data.requestId } : {});
  }
  return { start };
}
