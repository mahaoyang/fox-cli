import { mergeKiroModelCatalog, kiroModelOptions } from '../../shared/policies/kiro-model-options.js';
import { promptBlocks } from '../prompt-files.mjs';
import { extensions } from '../../shared/policies/providers.js';
import { sendJson, body } from '../http.mjs';
import { randomUUID } from 'node:crypto';

const CANCEL_FALLBACK_MS = 5000;

export function createTasksRoutes({ runner, queueService, promptService, modelService, compactService, acpProcesses, conversations, sessions, kiroModelRefreshes, kiroModels, rpc, initializations, reconnectSession, operation, hasActivePrompt, promptKey, cancellingPrompts, notify, settleCancelledPrompt, permissionRequests, answerPermission, refreshKiroModels }) {
  return async ({ req, res, url, id, action, item }) => {
      if (req.method === 'GET' && action === 'tasks') {
        const task = runner.get(id, url.searchParams.get('sessionId'), url.searchParams.get('taskId'));
        return sendJson(res, task ? 200 : 404, task || { error: '任务不存在或已过期' });
      }
      if (req.method === 'POST' && action === 'queue') {
        const data = await body(req);
        if (data.action === 'pause') queueService.pause(id, data.sessionId);
        else if (data.action === 'resume') queueService.resume(id, data.sessionId);
        else return sendJson(res, 400, { error: '无效队列操作' });
        return sendJson(res, 200, queueService.snapshot(id, data.sessionId));
      }
      if (req.method === 'GET' && action === 'model-options') {
        if (item.simulation || !acpProcesses.has(id)) return sendJson(res, 200, { configOptions: [] });
        if (item.provider === 'codex') return sendJson(res, 200, await rpc(id, 'fox/modelOptions', { cached: true, model: url.searchParams.get('model') || undefined, reasoningEffort: url.searchParams.has('reasoningEffort') ? url.searchParams.get('reasoningEffort') : item.settings.reasoningEffort }));
        if (!kiroModels.has(id) && !kiroModelRefreshes.has(id)) {
          const refresh = refreshKiroModels(item, acpProcesses.get(id).modelEnvironment, acpProcesses.get(id));
          kiroModelRefreshes.set(id, refresh);
          void refresh.finally(() => { if (kiroModelRefreshes.get(id) === refresh) kiroModelRefreshes.delete(id); });
        }
        await kiroModelRefreshes.get(id);
        const processRef = acpProcesses.get(id);
        if (extensions(initializations.get(id)).includes('_kiro/config/template')) {
          try {
            const template = await rpc(id, '_kiro/config/template', {}, 20000);
            if (acpProcesses.get(id) === processRef) kiroModels.set(id, mergeKiroModelCatalog(kiroModels.get(id), template));
          } catch { /* Keep the model list usable when capability discovery fails. */ }
        }
        return sendJson(res, 200, kiroModelOptions(kiroModels.get(id), conversations.get(id)?.values(), url.searchParams.get('model') || item.settings.model, url.searchParams.has('reasoningEffort') ? url.searchParams.get('reasoningEffort') : item.settings.reasoningEffort));
      }

      if (req.method === 'POST' && action === 'context') {
        const data = await body(req); const sessionId = data.sessionId || sessions.get(id);
        const entry = conversations.get(id)?.get(sessionId);
        if (!entry) return sendJson(res, 409, { error: '请先创建会话' });
        if (entry.disconnected) await reconnectSession(id, entry);
        const methods = extensions(initializations.get(id));
        if (!methods.includes(operation(id, 'context'))) return sendJson(res, 409, { error: '当前 CLI 未提供上下文查询' });
        const result = await rpc(id, operation(id, 'context'), { sessionId, ...(item.provider === 'kiro' ? { subcommand: 'show' } : {}) }, 20000);
        return sendJson(res, 200, { result });
      }
      // Some V3 builds implement this read-only endpoint without advertising it.

      if (req.method === 'POST' && action === 'usage') {
        const result = await rpc(id, operation(id, 'usage'), {}, 20000);
        if (!result?.success || !result.data) return sendJson(res, 502, { error: result?.message || '当前 CLI 未返回积分数据' });
        return sendJson(res, 200, { usage: result.data });
      }

      if (req.method === 'POST' && action === 'cancel') {
        const data = await body(req), sessionId = data.sessionId || sessions.get(id);
        const key = promptKey(id, sessionId);
        if (!hasActivePrompt(id, sessionId)) return sendJson(res, 409, { error: '当前没有正在回复的任务' });
        queueService.pause(id, sessionId);
        cancellingPrompts.add(key);
        try { if (item.provider === 'codex') await rpc(id, 'session/cancel', { sessionId }); else notify(id, 'session/cancel', { sessionId }); } catch (error) { cancellingPrompts.delete(key); throw error; }
        for (const request of permissionRequests.values()) if (request.instanceId === id && request.sessionId === sessionId) answerPermission(id, request.requestId, { outcome: 'cancelled' });
        // Fallback: finalize the turn if the CLI never returns stopReason "cancelled".
        if (item.provider !== 'codex' && settleCancelledPrompt) setTimeout(() => { if (cancellingPrompts.has(key)) settleCancelledPrompt(id, sessionId); }, CANCEL_FALLBACK_MS).unref?.();
        return sendJson(res, 200, { requested: true });
      }

      if (req.method === 'POST' && action === 'steer') {
        const data = await body(req);
        const methods = extensions(initializations.get(id));
        if (!methods.includes('_session/steer')) return sendJson(res, 409, { error: '当前 CLI 未声明支持中途插话' });
        const sessionId = data.sessionId || sessions.get(id), key = promptKey(id, sessionId), message = String(data.text || '').trim();
        if (!hasActivePrompt(id, sessionId) || cancellingPrompts.has(key) || (data.sessionId && data.sessionId !== sessionId)) return sendJson(res, 409, { error: '当前没有可插话的运行任务，内容已保留' });
        if (!message || message.startsWith('/')) return sendJson(res, 400, { error: '插话仅支持普通消息' });
        const prompt = await promptBlocks(message, conversations.get(id)?.get(sessionId), { ...(initializations.get(id)?.agentCapabilities?.promptCapabilities || {image:false}), provider:item.provider });
        if (item.provider !== 'codex' && prompt.some(b => b.type !== 'text')) return sendJson(res,400,{error:'当前 CLI 插话不支持图片，请用 Tab 排队'});
        // Attachment resolution is asynchronous: do not steer a different or finished turn.
        if (!hasActivePrompt(id, sessionId) || cancellingPrompts.has(key)) return sendJson(res, 409, { error: '当前回复已结束，内容已保留' });
        const result = await rpc(id, '_session/steer', { sessionId, message: item.provider === 'codex' ? message : prompt.map(b => b.text).join(''), prompt, messageId: randomUUID() });
        if (result?.queued !== true) return sendJson(res, 409, { error: result?.dropped || '插话未被接收，内容已保留' });
        return sendJson(res, 200, { result });
      }

      if (req.method === 'POST' && action === 'prompt') {
        const data = await body(req), sessionId = data.sessionId || sessions.get(id);
        const task = promptService.start(item, sessionId, data);
        if (data.async === true) return sendJson(res, 202, { task: runner.get(id, sessionId, task.taskId) });
        return sendJson(res, 200, { result: await task.promise });
      }
      if (req.method === 'POST' && action === 'model') {
        const data = await body(req), sessionId = data.sessionId || sessions.get(id);
        return sendJson(res, 200, await modelService.change(item, sessionId, data));
      }
      if (req.method === 'POST' && action === 'compact') {
        const data = await body(req), sessionId = data.sessionId || sessions.get(id);
        const result = await compactService.run(item, sessionId, data);
        return sendJson(res, data.async ? 202 : 200, result);
      }
      if (req.method === 'POST' && action === 'mode') { const data = await body(req); const sessionId = data.sessionId || sessions.get(id); if (!sessionId) return sendJson(res, 409, { error: '请先创建会话' }); const result = await rpc(id, 'session/set_mode', { sessionId, modeId: data.modeId }); return sendJson(res, 200, { result }); }

      if (req.method === 'POST' && action === 'permission') { const data = await body(req); const proc = acpProcesses.get(id); if (!proc) return sendJson(res, 409, { error: 'ACP 已停止' }); if (permissionRequests.has(`${id}:${data.requestId}`)) answerPermission(id, data.requestId, { outcome: 'selected', optionId: data.optionId, answers: data.answers }); return sendJson(res, 200, { ok: true }); }

  };
}
