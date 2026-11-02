import { TRANSFER_PROTOCOL_VERSION } from '../../shared/contracts/session-transfer.js';
import { transferReferences, referenceFormatter } from '../application/sessions/transfer-references.mjs';
import { contentText } from '../../shared/policies/content.js';
import { transferSettings, applyTransferSettings, transferredWorkState } from '../application/sessions/transfer-settings.mjs';
import { mergeQueue } from '../../shared/policies/queue.js';
import { openInFileManager } from '../file-manager.mjs';
import { liveSettingPatch } from '../../shared/policies/settings.js';
import { transferContextPlan, moveTransferFiles } from '../session-transfer.mjs';
import { addFile, searchFiles, previewFile } from '../prompt-files.mjs';
import { previewMessages } from '../../shared/policies/history-preview.js';
import { sendJson, body } from '../http.mjs';
import { copySettings } from '../creation-settings.mjs';
import fs from 'node:fs';
import path from 'node:path';

export function createSessionsRoutes({ DATA, sessionService, instances, instanceHome, save, lifecycle, conversations, sessions, saveConversations, sanitize, startAcp, kiroModelRefreshes, kiroModels, rpc, hasActivePrompt, publish, rememberSession, sessionRegistry, saveSessionRegistry, initializations }) {
  return async ({ req, res, url, id, action, item }) => {
      if (req.method === 'POST' && action === 'transfer') {
        const data = await body(req), target = instances.get(data.targetId);
        if (!target || target.archived || target.id === id) throw new Error('请选择另一份可用配置');
        // Session-level: only the migrating session must be idle. Other sessions of either account keep running.
        const lockSource = fn => lifecycle.exclusive(id, fn, { sessionId: data.sessionId });
        const lockTarget = fn => lifecycle.exclusive(target.id, fn, { allowBusy: true });
        const [first, second] = id < target.id ? [lockSource, lockTarget] : [lockTarget, lockSource];
        return await first(() => second(async () => {
          const original = conversations.get(id)?.get(data.sessionId);
          if (!original || original.archivedAt) throw new Error('当前会话不可迁移');
          await startAcp(target);
          if (target.provider !== 'codex' && !target.simulation) await kiroModelRefreshes.get(target.id);
          let settings = transferSettings(item, target, original);
          const cwd = original.cwd;
          let created, entry, transfer, committed = false;
          try {
            if (hasActivePrompt(id, data.sessionId)) throw new Error('请先停止回复，再迁移会话');
            await lifecycle.closeRuntime(id, original);
            transfer = await moveTransferFiles(original, DATA);
            created = { ...await rpc(target.id, 'session/new', { cwd, model: target.provider === 'codex' ? target.settings.model || undefined : undefined, mcpServers: [], _meta: { kiro: { ...(settings.trustAllTools ? { policyPreset: ['allow-all'] } : {}), ...(target.provider !== 'codex' && kiroModels.get(target.id)?.configOptions?.find(o => o.id === 'model')?.options?.some(o => o.value === target.settings.model) ? { modelId: target.settings.model } : {}) } } }), cwd };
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
            saveConversations(); committed = true;
            await lifecycle.retireTransferred(id, original);
            publish(target.id, 'conversations', sanitize(target));
            return sendJson(res, 200, { targetId: target.id, sessionId: created.sessionId });
          } catch (error) {
            if (!committed) {
              if (entry) conversations.get(target.id)?.delete(entry.sessionId);
              await transfer?.rollback();
              if (created) fs.rmSync(path.join(DATA, 'attachments', encodeURIComponent(created.sessionId).replace(/\./g, '%2E')), { recursive: true, force: true });
            }
            throw error;
          }
        }));
      }

      if (action === 'files' && ['GET','POST'].includes(req.method)) {
        const entry = conversations.get(id)?.get(url.searchParams.get('sessionId'));
        if (!entry || entry.archivedAt) return sendJson(res,409,{error:'请先选择可用会话'});
        if (req.method === 'GET' && url.searchParams.has('preview')) return sendJson(res,200,await previewFile(entry, url.searchParams.get('preview')));
        if (req.method === 'GET') return sendJson(res,200,await searchFiles(entry.cwd, (url.searchParams.get('q') || '').slice(0,200)));
        const data = await body(req,15_000_000);
        return await lifecycle.writeSession(id, entry.sessionId, async () => {
          if (conversations.get(id)?.get(entry.sessionId) !== entry || entry.archivedAt) {
            return sendJson(res, 409, { error: '会话已更改，请重试' });
          }
          const result = await addFile(entry, DATA, data, item.provider);
          saveConversations();
          return sendJson(res, 201, result);
        });
      }

      if (req.method === 'GET' && action === 'session-preview') {
        const entry = conversations.get(id)?.get(url.searchParams.get('sessionId'));
        if (!entry) return sendJson(res, 404, { error: '会话不存在' });
        const messages = previewMessages(entry.events);
        const rawBefore = url.searchParams.get('before');
        const before = rawBefore === null ? messages.length : Number(rawBefore);
        if (!Number.isInteger(before) || before < 0) return sendJson(res, 400, { error: '分页位置无效' });
        const end = Math.min(before, messages.length);
        const height = Math.min(1000, Math.max(200, Number(url.searchParams.get('height')) || 600));
        const columns = Math.min(140, Math.max(25, Math.floor((Number(url.searchParams.get('width')) || 700) / 8)));
        const budget = Math.ceil(height / 22) * 3;
        let start = end, rows = 0;
        while (start > 0 && rows < budget) {
          const m = messages[--start];
          rows += 2 + [m.text, m.input, m.output].filter(Boolean).join('\n').split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / columns)), 0);
        }
        return sendJson(res, 200, { title: entry.title, messages: messages.slice(start, end), before: start });
      }

      // Open sessions and history of one profile as plain data, for the client to merge across profiles.
      if (req.method === 'GET' && action === 'export-sessions') {
        const sessionsOut = [...(conversations.get(id)?.values() || [])].map(entry => ({
          sessionId: entry.sessionId, title: entry.title, state: entry.archivedAt ? 'history' : 'open',
          keep: Boolean(entry.keep), createdAt: entry.createdAt, lastActivityAt: entry.lastActivityAt, archivedAt: entry.archivedAt,
          cwd: entry.cwd, settings: entry.settings ? { model: entry.settings.model } : undefined,
          messages: previewMessages(entry.events).map(({ role, text, title, status, input, output, credits }) => ({ role, text, title, status, input, output, credits })),
        }));
        return sendJson(res, 200, { profile: { id, name: item.name, provider: item.provider }, sessions: sessionsOut });
      }

      // History body search is bounded: newest sessions first, a time budget and a text cap per session.
      // `scanned` lets the client continue with `skip` instead of the server ever scanning everything in one request.
      if (req.method === 'GET' && action === 'history-search') {
        const query = (url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 100);
        if (query.length < 2) return sendJson(res, 200, { keys: [], scanned: 0, total: 0 });
        const skip = Math.max(0, Number(url.searchParams.get('skip')) || 0);
        const archived = [...(conversations.get(id)?.values() || [])].filter(e => e.archivedAt).sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
        const BUDGET_MS = 150, MAX_SESSIONS = 300, TEXT_CAP = 400_000;
        const started = performance.now(), keys = [];
        let scanned = skip;
        for (const entry of archived.slice(skip, skip + MAX_SESSIONS)) {
          if (performance.now() - started > BUDGET_MS) break;
          scanned++;
          let text = '';
          for (const packet of entry.events || []) {
            const u = packet.update || packet, kind = u.sessionUpdate;
            if (kind !== 'user_message_chunk' && kind !== 'agent_message_chunk') continue;
            text += contentText(packet.historyText ?? u.content);
            if (text.length > TEXT_CAP) break;
          }
          if (text.toLowerCase().includes(query)) keys.push(entry.sessionId);
        }
        return sendJson(res, 200, { keys, scanned, total: archived.length });
      }

      if (req.method === 'PATCH' && action === 'session-title') {
        const data = await body(req), entry = conversations.get(id)?.get(data.sessionId);
        if (!entry) return sendJson(res, 404, { error: '会话不存在' });
        const title = typeof data.title === 'string' ? data.title.trim() : '';
        if (!title || title.length > 80) return sendJson(res, 400, { error: '名称需为 1–80 个字符' });
        entry.title = title; saveConversations(); publish(id, 'conversations', sanitize(item));
        return sendJson(res, 200, { title });
      }

      if (req.method === 'PATCH' && action === 'work-state') {
        const { sessionId, value } = await body(req);
        if (sessionId === '@new' ? lifecycle.isProfileLocked(id) : lifecycle.isLocked(id, sessionId)) return sendJson(res, 409, { error: '会话正在处理，请稍后重试' });
        const target = sessionId === '@new' ? item : conversations.get(id)?.get(sessionId);
        if (!target) return sendJson(res, 404, { error: '会话不存在' });
        if (!value || typeof value !== 'object' || Array.isArray(value)) return sendJson(res, 400, { error: '状态格式错误' });
        const clean = {};
        if (typeof value.draft === 'string') clean.draft = value.draft.slice(0, 200000);
        if (Array.isArray(value.queue)) {
          const normalize = entries => entries.slice(0, 500).filter(e => e && typeof e.id === 'string' && typeof e.text === 'string').map(({ editing, ...entry }) => ({ ...entry, text: entry.text.slice(0, 200000) }));
          const desired = normalize(value.queue);
          clean.queue = Array.isArray(value.queueBase)
            ? mergeQueue(normalize(value.queueBase), desired, target.workState?.queue, target.workState?.queueConsumed)
            : desired.filter(entry => !target.workState?.queueConsumed?.includes(entry.id));
          clean.queue = clean.queue.slice(0, 500);
        }
        // @new owns content only; its controls preview the current profile template.
        if (sessionId !== '@new') Object.assign(clean, liveSettingPatch(value));
        if (sessionId !== '@new' && Number.isFinite(value.threshold)) clean.threshold = Math.min(100, Math.max(1, Math.round(value.threshold)));
        if (typeof value.compactionBlocked === 'boolean') clean.compactionBlocked = value.compactionBlocked;
        if (value.pendingModelOptions === null) clean.pendingModelOptions = null;
        else if (value.pendingModelOptions && typeof value.pendingModelOptions === 'object' && !Array.isArray(value.pendingModelOptions)) {
          const pending = value.pendingModelOptions;
          clean.pendingModelOptions = {};
          if (typeof pending.model === 'string' && pending.model.length <= 256) clean.pendingModelOptions.model = pending.model;
          if (typeof pending.effortId === 'string' && pending.effortId.length <= 256 && typeof pending.effort === 'string' && pending.effort.length <= 256) {
            clean.pendingModelOptions.effortId = pending.effortId; clean.pendingModelOptions.effort = pending.effort;
          }
        }
        target.workState = { ...target.workState, ...clean, revision: (target.workState?.revision || 0) + 1 };
        if (sessionId !== '@new') target.settings = copySettings(target.settings, {
          ...liveSettingPatch(clean),
          ...(clean.threshold !== undefined ? { threshold: clean.threshold } : {}) });
        if (sessionId === '@new') save(); else saveConversations();
        return sendJson(res, 200, { ok: true, workState: target.workState });
      }

      if (req.method === 'POST' && (action === 'clear' || action === 'sessions')) {
        const data = await body(req);
        return sendJson(res, 200, await sessionService.create(item, data, { clear: action === 'clear', sessionId: data.sessionId }));
      }
      if (req.method === 'POST' && action === 'select-session') { const data = await body(req); const entry = await lifecycle.select(id, data.sessionId, data.connect !== false); return sendJson(res, 200, { ...entry, init: initializations.get(id) }); }

      if (req.method === 'GET' && action === 'history') return sendJson(res, 200, { sessions: lifecycle.history(id) });

      if (req.method === 'POST' && action === 'history-sync') {
        await startAcp(item);
        const count = await lifecycle.sync(id);
        return sendJson(res, 200, { imported: count, sessions: lifecycle.history(id) });
      }

      if (req.method === 'POST' && action === 'resume-session') {
        const data = await body(req);
        const entry = await lifecycle.restore(id, data.sessionId);
        return sendJson(res, 200, entry);
      }

      if (req.method === 'PATCH' && action === 'history') {
        const data = await body(req);
        return sendJson(res, 200, await lifecycle.keep(id, data.sessionId, data.keep));
      }

      if (req.method === 'POST' && action === 'archive-session') {
        const data = await body(req);
        return sendJson(res, 200, await lifecycle.archive(id, data.sessionId || sessions.get(id)));
      }

      if (req.method === 'POST' && action === 'delete-session') {
        const data = await body(req);
        return sendJson(res, 200, await lifecycle.remove(id, data.sessionId, data));
      }

      if (req.method === 'POST' && action === 'open-directory') {
        const data = await body(req);
        const entry = conversations.get(id)?.get(data.sessionId);
        if (data.target === 'path') {
          if (!entry) return sendJson(res, 400, { error: '会话不存在' });
          await openInFileManager(data.path, { cwd: entry.cwd });
        } else {
          const directory = data.target === 'workspace' ? item.cwd : data.target === 'session' ? entry?.cwd : null;
          if (!directory) return sendJson(res, 400, { error: '目录不存在或未选择会话' });
          await openInFileManager(directory, { cwd: item.cwd });
        }
        return sendJson(res, 200, { ok: true });
      }

  };
}
