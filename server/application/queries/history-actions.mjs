import { omitFlowInstructions } from '../../../shared/contracts/flow-instruction.js';
import { contentText } from '../../../shared/policies/content.js';
import { previewMessages } from '../../../shared/policies/history-preview.js';
import { readContextUpdate } from '../../../shared/policies/context-usage/index.js';
import { actionResult } from '../result.mjs';

export function createHistoryQueryActions({ lifecycle, conversations, sessions, readTranscriptPage }) {
  async function pageResponse(id, entry, query, project = page => page) {
    const rawBefore = query.get('before');
    const before = rawBefore == null ? undefined : Number(rawBefore);
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) return actionResult(400, { error: '分页位置无效' });
    const page = await readTranscriptPage(id, entry, { before, historyVersion: query.get('historyVersion') });
    return actionResult(200, project(page));
  }
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'session-transcript') {
        const entry = conversations.get(id)?.get(query.get('sessionId'));
        if (!entry || entry.archivedAt) return actionResult(404, { error: '会话不存在' });
        if (query.get('page') === '1' && readTranscriptPage) {
          const model = entry.session?.configOptions?.find(option => option.id === 'model')?.currentValue;
          return pageResponse(id, entry, query, ({ context, ...page }) => ({
            ...page, contextUsage: readContextUpdate(context, { provider: item.provider, model }),
          }));
        }
        const historyVersion = entry.historyVersion;
        const events = query.get('historyVersion') === historyVersion ? undefined : entry.events.slice();
        return actionResult(200, { historyVersion, events });
      }
      if (command === 'session-preview') {
        const entry = conversations.get(id)?.get(query.get('sessionId'));
        if (!entry) return actionResult( 404, { error: '会话不存在' });
        if (query.get('page') === '1' && readTranscriptPage) {
          return pageResponse(id, entry, query, ({ events, context, ...metadata }) => ({
            ...metadata, title: entry.title, messages: events && previewMessages(events),
          }));
        }
        const messages = previewMessages(entry.events);
        const rawBefore = query.get('before');
        const before = rawBefore === null ? messages.length : Number(rawBefore);
        if (!Number.isInteger(before) || before < 0) return actionResult( 400, { error: '分页位置无效' });
        const end = Math.min(before, messages.length);
        const height = Math.min(1000, Math.max(200, Number(query.get('height')) || 600));
        const columns = Math.min(140, Math.max(25, Math.floor((Number(query.get('width')) || 700) / 8)));
        const budget = Math.ceil(height / 22) * 3;
        let start = end, rows = 0;
        while (start > 0 && rows < budget) {
          const m = messages[--start];
          rows += 2 + [m.text, m.input, m.output].filter(Boolean).join('\n').split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / columns)), 0);
        }
        return actionResult( 200, { title: entry.title, messages: messages.slice(start, end), before: start });
      }

      // Open sessions and history of one profile as plain data, for the client to merge across profiles.
      if (command === 'export-sessions') {
        const sessionsOut = [...(conversations.get(id)?.values() || [])].map(entry => ({
          sessionId: entry.sessionId, title: entry.title, state: entry.archivedAt ? 'history' : 'open',
          keep: Boolean(entry.keep), createdAt: entry.createdAt, lastActivityAt: entry.lastActivityAt, archivedAt: entry.archivedAt,
          cwd: entry.cwd, settings: entry.settings ? { model: entry.settings.model } : undefined,
          messages: previewMessages(entry.events).map(({ role, text, title, status, input, output, credits }) => ({ role, text, title, status, input, output, credits })),
        }));
        return actionResult( 200, { profile: { id, name: item.name, provider: item.provider }, sessions: sessionsOut });
      }

      // History body search is bounded: newest sessions first, a time budget and a text cap per session.
      // `scanned` lets the client continue with `skip` instead of the server ever scanning everything in one request.
      if (command === 'history-search') {
        const query = (query.get('q') || '').trim().toLowerCase().slice(0, 100);
        if (query.length < 2) return actionResult( 200, { keys: [], scanned: 0, total: 0 });
        const skip = Math.max(0, Number(query.get('skip')) || 0);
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
            const body = contentText(packet.historyText ?? u.content);
            text += kind === 'user_message_chunk' ? omitFlowInstructions(body) : body;
            if (text.length > TEXT_CAP) break;
          }
          if (text.toLowerCase().includes(query)) keys.push(entry.sessionId);
        }
        return actionResult( 200, { keys, scanned, total: archived.length });
      }

      if (command === 'history') return actionResult( 200, { sessions: lifecycle.history(id) });

  };
}
