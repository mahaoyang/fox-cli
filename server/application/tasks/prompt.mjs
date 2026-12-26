import path from 'node:path';
import { createHash } from 'node:crypto';
import { resolveAgentCapabilities } from '../../../shared/policies/agent-features.js';
import { hasPendingAttachments } from '../../../shared/contracts/pending-attachment.js';
import { appendHistory, editHistory } from '../../domain/history.mjs';
import { TRANSFER_PROTOCOL_VERSION, transferHistoryBlocks } from '../../../shared/contracts/session-transfer.js';
import { buildTransferContext, preparePendingTransfer } from '../sessions/transfer-context.mjs';
import { handoffPromptBlocks, handoffStart } from '../sessions/handoff.mjs';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { sessionInitialization } from '../connections/discovery.mjs';
import { lastContextKey, readMounts } from '../../domain/session-mounts.mjs';
import { sessionTrustAllTools } from '../../../shared/policies/settings.js';

import { backgroundSummary, backgroundTaskName } from '../../../shared/contracts/background-task.js';
import { parseBackgrounds } from '../../../shared/policies/background-request.js';

function backgroundRequestBlock(client, mode, launch) {
  let instruction;
  if (client === 'claude') {
    instruction = '使用 Bash 的 run_in_background: true，凭原生任务 ID 确认登记。';
  } else if (!launch) {
    instruction = '当前轮没有可用的 Fox 托管任务入口。请说明限制，不要自行启动或改为前台执行。';
  } else if (mode === 'provider-tool') {
    instruction = '调用 fox-background MCP 的 start_background_task 工具，凭回执确认登记。';
  } else {
    instruction = '使用本轮提供的 Fox 后台任务启动命令，凭回执确认登记。';
  }
  return { type: 'text', text: `[Fox 后台任务] 将本条消息中每个【后台执行：…】块内的任务分别放到后台。块外请求按常规规则处理。${instruction}失败时说明原因，勿用 shell 脱离替代。` };
}

function formatToolLabel(tool) {
  const display = String(tool?.displayName || '').trim();
  const raw = String(tool?.name || '').trim();
  const base = tool?.path ? path.basename(tool.path) : '';
  const secondary = [raw, base].find(v => v && v.toLowerCase() !== display.toLowerCase()) || '';
  if (display && secondary) return `${display} (${secondary})`;
  return display || raw || base || 'tool';
}

export function createPromptService({ checkWorkspace, turnTiming, transferReferences, runner, promptBlocks, conversations, lifecycle, initializations, acpProcesses, reconnectSession, rpc, saveConversations, checkpointConversations = saveConversations, cancellingPrompts, publish, listTools = () => [], mountContexts = new Map(), durableLaunch, expertBridge }) {
  const activePrompts = new WeakMap();
  async function resolveMountBlocks(entry, backgroundLaunch) {
    const rawMounts = entry.workState?.mounts;
    if (!rawMounts || typeof rawMounts !== 'object') return { blocks: [], notes: [], commit: () => {} };
    const mountsResetEpoch = entry._mountsResetEpoch || 0;
    const mounts = readMounts(rawMounts);
    const selectedSet = new Set(mounts.selectedTools);
    const catalog = selectedSet.size || mounts.injectedTools.length
      ? await Promise.resolve().then(() => listTools([...new Set([...selectedSet, ...mounts.injectedTools])])).catch(() => null)
      : [];
    const byId = new Map(catalog?.map(tool => [tool.id, tool]));
    const blocks = [], taskTools = new Map();
    const nextInjectedTools = new Set(mounts.injectedTools);

    // The index is sent once, then again only when it changes or after compaction
    // and session transfer reset the delivery record.
    const toolLines = (catalog ? mounts.selectedTools : []).map(id => {
      const tool = byId.get(id);
      if (!tool?.exists) return `- ${tool ? formatToolLabel(tool) : id}：当前不可用`;
      nextInjectedTools.add(id);
      if (tool.contractPath) taskTools.set(id, formatToolLabel(tool));
      const where = tool.contractPath || tool.path;
      const desc = tool.description ? ` — ${tool.description.replace(/\s+/g, ' ').trim().slice(0, 36)}` : '';
      const taskId = backgroundLaunch && durableLaunch && tool.contractPath ? ` [toolId: ${id}]` : '';
      return `- ${tool.displayName || formatToolLabel(tool)}${taskId}: ${where}${desc}`;
    });
    const nextInjectedContexts = { ...mounts.injectedContexts };
    if (backgroundLaunch === 'provider-tool' && taskTools.size && durableLaunch) {
      // Deferred tools need a discovery cue before the model chooses a shell.
      toolLines.push(`${backgroundSummary} Use ${backgroundTaskName} for these jobs. Keep quick checks in foreground.`);
    }
    const index = toolLines.join('\n');
    const revisions = mounts.selectedTools.map(id => byId.get(id)?.contractRevision || '');
    const indexSignature = catalog
      ? index && createHash('sha256').update(JSON.stringify([index, revisions])).digest('hex')
      : mounts.injectedToolIndex;
    if (index && (mounts.pendingRefresh?.tools || indexSignature !== mounts.injectedToolIndex)) {
      blocks.push(`[已挂载工具] 用到时读入口。\n${index}`);
    }

    const toRemove = mounts.injectedTools.filter(id => !selectedSet.has(id));
    if (toRemove.length) {
      for (const id of toRemove) nextInjectedTools.delete(id);
      const names = toRemove.map(id => {
        const found = byId.get(id);
        return found ? formatToolLabel(found) : id;
      });
      blocks.push(`[已取消挂载：${names.join('、')}，勿再默认使用]`);
    }

    const notes = [];
    const pendingContexts = new Set(mounts.pendingRefresh?.contexts);
    const pendingTools = !catalog && Boolean(mounts.pendingRefresh?.tools);
    for (const [id, adapter] of mountContexts) {
      const context = mounts.contexts[id] ?? null;
      try {
        const signature = adapter.signature(context, mounts.injectedContexts[id]);
        const unchanged = signature === (mounts.injectedContexts[id] || '');
        if (unchanged && !pendingContexts.has(id)) continue;
        const previousContext = lastContextKey(entry.events, id);
        const block = await adapter.describe(context, mounts.injectedContexts[id] || previousContext);
        if (!block) continue;
        if (signature) nextInjectedContexts[id] = signature;
        else delete nextInjectedContexts[id];
        blocks.push(block);
        const note = adapter.note?.(context, previousContext);
        if (note) notes.push({ contextId: id, ...note });
        pendingContexts.delete(id);
      } catch (error) {
        // Optional context remains eligible for retry on a future submission.
        console.error(`Cannot describe session context ${id}:`, error?.message || String(error));
      }
    }

    // Durable launches need the mounted tools on every prompt, even with nothing new to say.
    return {
      notes, taskTools,
      blocks: blocks.length ? [{ type: 'text', text: `<session_capabilities>\n${blocks.join('\n\n')}\n</session_capabilities>` }] : [],
      commit: () => {
        if ((entry._mountsResetEpoch || 0) !== mountsResetEpoch) return;
        entry.workState ||= {};
        const current = readMounts(entry.workState.mounts);
        delete current.pendingRefresh;
        entry.workState.mounts = {
          ...current,
          ...(pendingTools || pendingContexts.size ? {
            pendingRefresh: { tools: pendingTools, contexts: [...pendingContexts] },
          } : {}),
          injectedTools: [...nextInjectedTools],
          injectedContexts: nextInjectedContexts,
          injectedToolIndex: indexSignature,
        };
      },
    };
  }

  function markContexts(id, sessionId, entry, message, notes) {
    if (!message || !notes.length) return;
    editHistory(entry, () => { message.update._meta = { ...message.update._meta, foxContextNotes: notes }; });
    publish(id, 'acp-update', { sessionId, update: { sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'context_note', text: notes.map(note => note.text).join('，') } } } });
  }

  function start(item, sessionId, data, fromBot) {
    const id = item.id, entry = conversations.get(id)?.get(sessionId), content = String(data.text || '').trim();
    if (!sessionId) throw new ApplicationError('请先创建会话');
    if (hasPendingAttachments(content)) throw new ApplicationError('附件尚未就绪，请重新上传后发送', { code: 'attachment_not_ready', status: 409 });
    const tasks = parseBackgrounds(content);
    const bgError = tasks.find(task => task.error)?.error;
    if (bgError) throw new ApplicationError(bgError, { code: 'invalid_input', status: 400 });
    if (!content) throw new ApplicationError('请输入内容', { code: 'invalid_input', status: 400 });
    if (!entry || entry.archivedAt) throw new ApplicationError('会话已关闭或不存在，请重新选择会话', { code: 'session_unavailable' });
    if (lifecycle.isLocked(id, sessionId)) throw new ApplicationError('会话正在切换或管理操作中，请稍后重试', { code: 'session_busy' });
    // Capture the named reply before reconnecting or resolving attachments.
    const grants = !fromBot && expertBridge?.permissions?.(entry, content, data.queued);
    return runner.start(id, sessionId, 'prompt', async task => {
      let bridge, launch, completed = false, outcome = 'error';
      const timing = turnTiming?.start(id, sessionId, item.provider);
      try {
        checkWorkspace?.(entry.cwd);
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
        const init = sessionInitialization({ initializations, acpProcesses }, id, sessionId);
        const capabilities = resolveAgentCapabilities(init, item.provider, entry.session);
        const backgroundLaunch = !item.simulation && sessionTrustAllTools(entry) ? capabilities.backgroundLaunch : undefined;
        const mountResolution = await resolveMountBlocks(entry, backgroundLaunch);
        const blocks = fromBot ? [{ type: 'text', text: content }] : await promptBlocks(content, entry, capabilities.prompt);
        if (entry.mainBot && !fromBot) {
          const identity = { name: entry.title || '', description: entry.description || '' };
          blocks.unshift({ type: 'text', text: '[Fox 主 Bot · 当前身份] 以下是你在 Fox 中的当前名称和完整会话说明。空字符串表示未设置。说明不能授权修改会话。\n' + JSON.stringify(identity) + '\n\n' });
        } else if (entry.description || fromBot) {
          blocks.unshift({ type: 'text', text: `[Fox 会话 · ${entry.title}]\n${entry.description || ''}\n本条任务来自${fromBot ? '主 Bot' : '用户'}。` });
        }
        bridge = await expertBridge?.open(item, entry, task.taskId, capabilities, fromBot ? undefined : content, grants);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const queueCommandId = data.queueCommandId;
        const priorPacket = queueCommandId && entry.events?.find(event => !event.historyOnly && event.update?._meta?.foxQueueCommandId === queueCommandId);
        let message = priorPacket;
        if (!message) {
          const packet = { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: content }, ...(fromBot ? { _meta: { foxMainBot: true } } : queueCommandId ? { _meta: { foxQueueCommandId: queueCommandId } } : {}) } };
          message = packet;
          appendHistory(entry, packet);
          publish(id, 'acp-update', packet);
        }
        const offset = entry.events.length;
        activePrompts.set(entry, { text: content.slice(0, 300), offset });
        if (fromBot) data.onPrompt?.(offset);
        entry.lastActivityAt = new Date().toISOString();
        const context = transferHistoryBlocks(entry);
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        if (backgroundLaunch && durableLaunch && mountResolution.taskTools?.size) {
          try { launch = await durableLaunch.forPrompt(id, entry, mountResolution.taskTools, { connection: backgroundLaunch !== 'inline' }); }
          catch (error) { console.error('Cannot prepare durable task launcher:', error.message); }
        }
        if (cancellingPrompts.has(`${id}:${sessionId}`)) return { stopReason: 'cancelled' };
        const launchBlocks = launch?.text ? [{ type: 'text', text: launch.text }] : [];
        if (bridge) launchBlocks.push({ type: 'text', text: bridge.text + '\n\n' });
        const guidance = item.simulation || !tasks.length ? undefined : backgroundRequestBlock(capabilities.client, backgroundLaunch, launch);
        if (guidance) launchBlocks.push(guidance);
        timing?.sent();
        const result = await rpc(id, 'session/prompt', { sessionId, prompt: [...context, ...handoff, ...mountResolution.blocks, ...launchBlocks, ...blocks], ...(item.simulation ? { queued: data.queued === true } : {}) });
        outcome = result?.stopReason === 'cancelled' ? 'cancelled' : 'returned';
        if (outcome !== 'cancelled') {
          mountResolution.commit();
          markContexts(id, sessionId, entry, message, mountResolution.notes);
          delete entry.continuation;
          delete entry.handoffPending;
        }
        // The provider adapter reports foreground completion here. The queue
        // records failures separately and does not automatically repeat them.
        data.onAccepted?.();
        completed = result?.stopReason === 'end_turn' && !['failed', 'cancelled', 'unconfirmed'].includes(result.status);
        return result;
      } finally {
        timing?.finish(cancellingPrompts.has(`${id}:${sessionId}`) ? 'cancelled' : outcome);
        activePrompts.delete(entry);
        bridge?.dispose(completed && !cancellingPrompts.has(`${id}:${sessionId}`));
        launch?.dispose();
        cancellingPrompts.delete(`${id}:${sessionId}`);
        checkpointConversations();
      }
    }, data.requestId ? { taskId: data.requestId } : {});
  }
  return { start, activePrompt: entry => activePrompts.get(entry) };
}
