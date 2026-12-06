import path from 'node:path';
import { hasPendingAttachments } from '../../../shared/contracts/pending-attachment.js';
import { appendHistory } from '../../domain/history.mjs';
import { TRANSFER_PROTOCOL_VERSION, transferHistoryBlocks } from '../../../shared/contracts/session-transfer.js';
import { buildTransferContext, preparePendingTransfer } from '../sessions/transfer-context.mjs';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { channelMountSig, normalizeMountsPatch } from '../../domain/session-mounts.mjs';

function formatToolLabel(tool) {
  const display = String(tool?.displayName || '').trim();
  const raw = String(tool?.name || '').trim();
  const base = tool?.path ? path.basename(tool.path) : '';
  const secondary = [raw, base].find(v => v && v.toLowerCase() !== display.toLowerCase()) || '';
  if (display && secondary) return `${display} (${secondary})`;
  return display || raw || base || 'tool';
}

export function createPromptService({ transferReferences, runner, promptBlocks, conversations, lifecycle, initializations, reconnectSession, rpc, saveConversations, checkpointConversations = saveConversations, cancellingPrompts, publish, toolsService = null }) {
  async function resolveMountsPrefix(entry) {
    const rawMounts = entry.workState?.mounts;
    if (!rawMounts || typeof rawMounts !== 'object') return { prefix: '', commit: () => {} };
    const mounts = normalizeMountsPatch(rawMounts, rawMounts);
    const selectedSet = new Set(mounts.selectedTools);
    const injectedSet = new Set(mounts.injectedTools);
    const needCatalog = selectedSet.size > 0 || injectedSet.size > 0 || Boolean(mounts.channel?.channelId);
    const catalog = needCatalog && toolsService?.list ? await Promise.resolve().then(() => toolsService.list()).catch(() => []) : [];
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

    let nextChannelSig = mounts.injectedChannelSig;
    const desiredSig = channelMountSig(mounts.channel);
    if (desiredSig && desiredSig !== mounts.injectedChannelSig) {
      nextChannelSig = desiredSig;
      const lines = [];
      const bridge = catalog.find(t => t.name === 'channel-bridge' && t.exists);
      if (bridge) {
        const contract = bridge.contractPath ? `（先阅读契约：${bridge.contractPath}）` : '';
        lines.push(`- ${formatToolLabel(bridge)}: ${bridge.path}${contract}`);
      }
      lines.push(`- 当前频道: ${mounts.channel.channelName || mounts.channel.channelId} (channel_id: ${mounts.channel.channelId})`);
      if (mounts.channel.playlistId) {
        lines.push(`- 默认播放列表: ${mounts.channel.playlistTitle || mounts.channel.playlistId} (playlist_id: ${mounts.channel.playlistId})`);
      }
      blocks.push(`[本会话关联频道上下文（已自动加载 channel-bridge）]\n${lines.join('\n')}`);
    } else if (!desiredSig && mounts.injectedChannelSig) {
      nextChannelSig = '';
      blocks.push('[本会话已取消关联频道上下文（后续请勿再默认操作之前的频道或播放列表）]');
    }

    if (!blocks.length) return { prefix: '', commit: () => {} };
    const mountsResetEpoch = entry._mountsResetEpoch || 0;
    return {
      prefix: `${blocks.join('\n\n')}\n\n`,
      commit: () => {
        if ((entry._mountsResetEpoch || 0) !== mountsResetEpoch) return;
        entry.workState ||= {};
        const latest = normalizeMountsPatch(entry.workState.mounts, entry.workState.mounts);
        entry.workState.mounts = {
          selectedTools: latest.selectedTools,
          channel: latest.channel,
          injectedTools: [...nextInjectedTools],
          injectedChannelSig: nextChannelSig,
        };
      },
    };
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
        const mountResolution = await resolveMountsPrefix(entry);
        const outgoingContent = mountResolution.prefix ? `${mountResolution.prefix}${content}` : content;
        const blocks = await promptBlocks(outgoingContent, entry, capabilities);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const queueCommandId = data.queueCommandId;
        const priorPacket = queueCommandId && entry.events?.some(event => event.update?._meta?.foxQueueCommandId === queueCommandId);
        if (!priorPacket) {
          const packet = { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: content }, ...(queueCommandId ? { _meta: { foxQueueCommandId: queueCommandId } } : {}) } };
          appendHistory(entry, packet);
          publish(id, 'acp-update', packet);
        }
        entry.lastActivityAt = new Date().toISOString();
        const context = transferHistoryBlocks(entry);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const result = await rpc(id, 'session/prompt', { sessionId, prompt: [...context, ...blocks], ...(item.simulation ? { queued: data.queued === true } : {}) });
        mountResolution.commit();
        // ACP prompt has no separate acceptance acknowledgement. Consume queued
        // work after a successful response. The queue consumer records errors
        // separately and advances without automatically repeating a failed item.
        data.onAccepted?.();
        delete entry.continuation;
        return result;
      } finally {
        cancellingPrompts.delete(`${id}:${sessionId}`);
        checkpointConversations();
      }
    }, data.requestId ? { taskId: data.requestId } : {});
  }
  return { start };
}
