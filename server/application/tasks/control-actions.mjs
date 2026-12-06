import { hasPendingAttachments } from '../../../shared/contracts/pending-attachment.js';
import { extensions } from '../../../shared/policies/providers.js';
import { actionResult } from '../result.mjs';
import { randomUUID } from 'node:crypto';
const CANCEL_FALLBACK_MS = 5000;

export function createTaskControlActions({ runner, promptBlocks, modeService, compaction, acpProcesses, conversations, rpc, initializations, hasActivePrompt, promptKey, cancellingPrompts, notify, settleCancelledPrompt, permissionRequests, answerPermission }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'cancel') {
        const data = input, sessionId = data.sessionId;
        if (!sessionId) return actionResult( 409, { error: '当前会话已切换' });
        const key = promptKey(id, sessionId);
        const currentTask = () => runner?.list(id).find(active => active.sessionId === sessionId);
        const task = currentTask();
        if (data.taskId !== undefined && (!task || task.taskId !== data.taskId)) {
          return actionResult(409, { code: 'task_changed', error: '原任务已结束或已切换' });
        }
        const isCurrent = () => !task?.taskId || currentTask()?.taskId === task.taskId;
        if (task?.kind === 'compact') {
          const force = data.force === true || compaction.isCancelling?.(id, sessionId);
          compaction.requestCancel(id, sessionId);
          for (const request of permissionRequests.values()) if (request.instanceId === id && request.sessionId === sessionId) answerPermission(id, request.requestId, { outcome: 'cancelled' });
          const fallback = () => {
            if (!isCurrent()) return;
            compaction.forceCancel?.(id, sessionId);
            settleCancelledPrompt?.(id, sessionId);
          };
          if (force) {
            try { notify(id, 'session/cancel', { sessionId }); } catch {}
            fallback();
            return actionResult( 200, { requested: true, forced: true, kind: 'compact' });
          }
          try {
            if (item.provider === 'codex') await rpc(id, 'session/cancel', { sessionId }, CANCEL_FALLBACK_MS);
            else notify(id, 'session/cancel', { sessionId });
          } catch {
            fallback();
            return actionResult( 200, { requested: true, forced: true, kind: 'compact' });
          }
          setTimeout(() => { if (compaction.isCancelling?.(id, sessionId)) fallback(); }, CANCEL_FALLBACK_MS).unref?.();
          return actionResult( 200, { requested: true, kind: 'compact' });
        }
        if (!hasActivePrompt(id, sessionId)) return actionResult( 409, { error: '当前没有正在回复的任务' });
        const force = data.force === true || cancellingPrompts.has(key);
        cancellingPrompts.add(key);
        for (const request of permissionRequests.values()) if (request.instanceId === id && request.sessionId === sessionId) answerPermission(id, request.requestId, { outcome: 'cancelled' });
        if (force) {
          try { notify(id, 'session/cancel', { sessionId }); } catch {}
          settleCancelledPrompt?.(id, sessionId);
          return actionResult( 200, { requested: true, forced: true });
        }
        try {
          if (item.provider === 'codex') await rpc(id, 'session/cancel', { sessionId }, CANCEL_FALLBACK_MS);
          else notify(id, 'session/cancel', { sessionId });
        } catch (error) {
          if (!isCurrent()) return actionResult(409, { code: 'task_changed', error: '原任务已结束或已切换' });
          if (settleCancelledPrompt?.(id, sessionId)) return actionResult( 200, { requested: true, forced: true });
          cancellingPrompts.delete(key); throw error;
        }
        // Release the caller with an unconfirmed result if the provider never responds.
        if (settleCancelledPrompt) setTimeout(() => { if (isCurrent() && cancellingPrompts.has(key)) settleCancelledPrompt(id, sessionId); }, CANCEL_FALLBACK_MS).unref?.();
        return actionResult( 200, { requested: true });
      }

      if (command === 'steer') {
        // Only a definite rejection permits enqueueing. Transport failures leave
        // acceptance unknown and must not cause a second delivery.
        const rejected = error => actionResult(409, { error, code: 'steer_rejected' });
        const data = input;
        const methods = extensions(initializations.get(id));
        if (!methods.includes('_session/steer')) return rejected('当前 CLI 未声明支持中途插话');
        const sessionId = data.sessionId, key = promptKey(id, sessionId), message = String(data.text || '').trim();
        if (!hasActivePrompt(id, sessionId) || cancellingPrompts.has(key)) return rejected('当前没有可插话的运行任务');
        if (hasPendingAttachments(message)) return actionResult(409, { error: '附件尚未就绪，请重新上传后发送', code: 'attachment_not_ready' });
        if (!message || message.startsWith('/')) return rejected('插话仅支持普通消息');
        const taskId = runner?.list(id).find(task => task.sessionId === sessionId)?.taskId;
        const prompt = await promptBlocks(message, conversations.get(id)?.get(sessionId), { ...(initializations.get(id)?.agentCapabilities?.promptCapabilities || {image:false}), provider:item.provider });
        if (item.provider !== 'codex' && prompt.some(b => b.type !== 'text')) return rejected('当前 CLI 插话不支持图片');
        // Attachment resolution is asynchronous: do not steer a different or finished turn.
        if (!hasActivePrompt(id, sessionId) || cancellingPrompts.has(key) || (taskId && runner.list(id).find(task => task.sessionId === sessionId)?.taskId !== taskId)) return rejected('当前回复已结束');
        let result;
        try { result = await rpc(id, '_session/steer', { sessionId, message: item.provider === 'codex' ? message : prompt.map(b => b.text).join(''), prompt, messageId: randomUUID() }); }
        catch (error) { if (error.rpcRejected) return rejected(error.message); throw error; }
        if (result?.queued === false || result?.dropped) return rejected(result?.dropped || '插话未被接收');
        if (result?.queued !== true) return actionResult(409, { error: '插话接收结果尚未确认，输入已保留，请检查对话后再试', code: 'steer_unconfirmed' });
        return actionResult( 200, { result });
      }

      if (command === 'mode') { const data = input; const sessionId = data.sessionId; if (!sessionId) return actionResult( 409, { error: '请先创建会话' }); const result = await modeService.change(item, sessionId, data); return actionResult( 200, { result }); }

      if (command === 'permission') { const data = input; const proc = acpProcesses.get(id); if (!proc) return actionResult( 409, { error: 'ACP 已停止' }); if (permissionRequests.has(`${id}:${data.requestId}`)) answerPermission(id, data.requestId, { outcome: 'selected', optionId: data.optionId, answers: data.answers }); return actionResult( 200, { ok: true }); }

  };
}
