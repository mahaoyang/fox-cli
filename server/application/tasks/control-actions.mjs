import { expertModel } from '../../domain/expert-directory.mjs';
import { hasPendingAttachments } from '../../../shared/contracts/pending-attachment.js';
import { resolveAgentCapabilities } from '../../../shared/policies/agent-features.js';
import { actionResult } from '../result.mjs';
import { sessionInitialization } from '../connections/discovery.mjs';
import { backgroundTaskOwners, listBackgroundTasks } from './background-activity.mjs';
import { randomUUID } from 'node:crypto';
const CANCEL_FALLBACK_MS = 5000;

export function createSteerAction({ expertBridge, runner, promptBlocks, conversations, providerTasks, initializations, acpProcesses, hasActivePrompt, promptKey, cancellingPrompts }) {
  return async (item, data, canSend = () => true, fromBot = false, queueCommand) => {
    // Only a definite rejection permits enqueueing. Transport failures leave
    // acceptance unknown and must not cause a second delivery.
    const rejected = (error, retryable = false) => actionResult(409, { error, code: 'steer_rejected', retryable });
    const id = item.id;
    const sessionId = data.sessionId, key = promptKey(id, sessionId), message = String(data.text || '').trim();
    const entry = conversations.get(id)?.get(sessionId);
    const init = sessionInitialization({ initializations, acpProcesses }, id, sessionId);
    const capabilities = resolveAgentCapabilities(init, item.provider, entry?.session);
    const method = capabilities.operations.steer;
    if (fromBot && !capabilities.expertSteer) return rejected('当前 CLI 不支持主 Bot 插话，请使用排队');
    if (fromBot && expertModel(entry).queueOnly) return rejected('当前模型忙时只接受主 Bot 排队');
    if (!method) return rejected('当前 CLI 未声明支持中途插话');
    if (cancellingPrompts.has(key)) return rejected('回复正在停止');
    if (!hasActivePrompt(id, sessionId)) return rejected('当前没有可插话的运行任务', true);
    if (hasPendingAttachments(message)) return actionResult(409, { error: '附件尚未就绪，请重新上传后发送', code: 'attachment_not_ready' });
    if (!message || message.startsWith('/')) return rejected('插话仅支持普通消息');
    const taskId = runner?.list(id).find(task => task.sessionId === sessionId)?.taskId;
    const acceptPermissions = fromBot ? undefined : expertBridge?.beginUserSteer(id, sessionId, taskId, message, queueCommand);
    let prompt;
    try { prompt = fromBot ? [{ type: 'text', text: message }] : await promptBlocks(message, entry, capabilities.prompt); }
    catch (error) { return rejected(error.message); }
    const payload = providerTasks.steerPayload(item, { sessionId, message, prompt, session: entry?.session });
    if (!payload) return rejected('当前 CLI 插话不支持图片');
    // Attachment resolution is asynchronous: do not steer a different or finished turn.
    if (!hasActivePrompt(id, sessionId) || cancellingPrompts.has(key) || (taskId && runner.list(id).find(task => task.sessionId === sessionId)?.taskId !== taskId)) return rejected('当前回复已结束');
    if (!canSend()) return rejected('队列已暂停或回复已切换');
    let result;
    try { result = await providerTasks.steer(id, method, { ...payload, messageId: randomUUID(), ...(fromBot ? { foxMainBot: true } : {}) }); }
    catch (error) { if (error.rpcRejected) return rejected(error.message); throw error; }
    if (result?.queued === false || result?.dropped) return rejected(result?.dropped || '插话未被接收', result.retryable === true);
    if (result?.queued !== true) return actionResult(409, { error: '插话接收结果尚未确认，输入已保留，请检查对话后再试', code: 'steer_unconfirmed' });
    acceptPermissions?.();
    return actionResult(200, { result });
  };
}

export function createTaskControlActions(deps) {
  const { durableTasks, runner, modeService, compaction, acpProcesses, conversations, providerTasks, initializations, hasActivePrompt, promptKey, cancellingPrompts, settleCancelledPrompt, permissionRequests, answerPermission } = deps;
  const steer = createSteerAction(deps);
  return async ({ operation: command, input = {}, id, item }) => {
      if (command === 'cancel') {
        const data = input, sessionId = data.sessionId;
        if (!sessionId) return actionResult(409, { error: '当前会话已切换' });
        const key = promptKey(id, sessionId);
        const session = conversations?.get(id)?.get(sessionId)?.session;
        const cancelPermissions = () => {
          if (sessionInitialization({ acpProcesses, initializations }, id, sessionId)?.protocolVersion === 2) return;
          for (const request of permissionRequests.values()) {
            if (request.instanceId === id && request.sessionId === sessionId) answerPermission(id, request.requestId, { outcome: 'cancelled' });
          }
        };
        const currentTask = () => runner?.list(id).find(active => active.sessionId === sessionId);
        const task = currentTask();
        if (data.taskId !== undefined && (!task || task.taskId !== data.taskId)) {
          return actionResult(409, { code: 'task_changed', error: '原任务已结束或已切换' });
        }
        const isCurrent = () => !task?.taskId || currentTask()?.taskId === task.taskId;
        if (task?.kind === 'compact') {
          const force = data.force === true || compaction.isCancelling?.(id, sessionId);
          compaction.requestCancel(id, sessionId);
          cancelPermissions();
          const fallback = () => {
            if (!isCurrent()) return;
            compaction.forceCancel?.(id, sessionId);
            settleCancelledPrompt?.(id, sessionId);
          };
          if (force) {
            try { providerTasks.cancel(item, id, sessionId, { force: true, session }); } catch {}
            fallback();
            return actionResult(200, { requested: true, forced: true, kind: 'compact' });
          }
          try {
            await providerTasks.cancel(item, id, sessionId, { timeout: CANCEL_FALLBACK_MS, session });
          } catch {
            fallback();
            return actionResult(200, { requested: true, forced: true, kind: 'compact' });
          }
          setTimeout(() => { if (compaction.isCancelling?.(id, sessionId)) fallback(); }, CANCEL_FALLBACK_MS).unref?.();
          return actionResult(200, { requested: true, kind: 'compact' });
        }
        if (!hasActivePrompt(id, sessionId)) return actionResult(409, { error: '当前没有正在回复的任务' });
        const force = data.force === true || cancellingPrompts.has(key);
        cancellingPrompts.add(key);
        cancelPermissions();
        if (force) {
          try { providerTasks.cancel(item, id, sessionId, { force: true, session }); } catch {}
          settleCancelledPrompt?.(id, sessionId);
          return actionResult(200, { requested: true, forced: true });
        }
        try {
          await providerTasks.cancel(item, id, sessionId, { timeout: CANCEL_FALLBACK_MS, session });
        } catch (error) {
          if (!isCurrent()) return actionResult(409, { code: 'task_changed', error: '原任务已结束或已切换' });
          if (settleCancelledPrompt?.(id, sessionId)) return actionResult(200, { requested: true, forced: true });
          cancellingPrompts.delete(key); throw error;
        }
        // Release the caller with an unconfirmed result if the provider never responds.
        if (settleCancelledPrompt) setTimeout(() => { if (isCurrent() && cancellingPrompts.has(key)) settleCancelledPrompt(id, sessionId); }, CANCEL_FALLBACK_MS).unref?.();
        return actionResult(200, { requested: true });
      }

      if (command === 'background-task') {
        const { action, sessionId, toolCallId, taskOwner } = input;
        if (action === 'list') return actionResult(200, { tasks: listBackgroundTasks(deps, id, sessionId) });
        const owners = backgroundTaskOwners(conversations, id, sessionId);
        const origins = [...owners.values()];
        if (!['output', 'stop'].includes(action) || typeof toolCallId !== 'string' || !toolCallId) {
          return actionResult(400, { error: '无效的后台任务操作' });
        }
        if (toolCallId.startsWith('fox-durable:')) {
          for (const owner of origins) {
            const result = durableTasks?.operate(owner.profileId, owner.sessionId, toolCallId, action);
            if (result) return actionResult(200, result);
          }
          return actionResult(409, { error: '后台任务当前无法执行此操作' });
        }
        const owner = taskOwner ? owners.get(`${taskOwner.profileId}:${taskOwner.sessionId}`) : origins[0];
        const proc = owner && acpProcesses.get(owner.profileId);
        if (!proc?.backgroundTask) return actionResult(409, { error: '当前 CLI 不支持操作此后台任务' });
        try { return actionResult(200, await proc.backgroundTask(owner.sessionId, { toolCallId, action })); }
        catch (error) { if (error.rpcRejected) return actionResult(409, { error: error.message }); throw error; }
      }

      if (command === 'steer') return steer(item, input);

      if (command === 'mode') { const data = input; const sessionId = data.sessionId; if (!sessionId) return actionResult(409, { error: '请先创建会话' }); const result = await modeService.change(item, sessionId, data); return actionResult(200, { result }); }

      if (command === 'permission') { const data = input; const proc = acpProcesses.get(id); if (!proc) return actionResult(409, { error: 'ACP 已停止' }); if (permissionRequests.has(`${id}:${data.requestId}`)) answerPermission(id, data.requestId, { outcome: 'selected', optionId: data.optionId, answers: data.answers }); return actionResult(200, { ok: true }); }

  };
}
