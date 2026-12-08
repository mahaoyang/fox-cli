import { actionResult } from '../result.mjs';
import { latestContext, readContextUpdate } from '../../../shared/policies/context-usage/index.js';
import { conversationMetadata } from '../../domain/conversation-record.mjs';

export function createSessionLifecycleActions({ sessionService, lifecycle, sessions, startAcp, initializations, readTranscriptPage }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'clear-preview') return actionResult(200, sessionService.clearPreview(id, query.get('sessionId'), query.get('scope') === 'account'));
      if (command === 'create') {
        const data = input;
        return actionResult( 200, await sessionService.create(item, data, { clear: variant === 'clear' || variant === 'reset-context', reset: variant === 'reset-context', sessionId: data.sessionId }));
      }
      if (command === 'select-session') {
        const data = input;
        const entry = await lifecycle.select(id, data.sessionId, data.connect !== false, { restore: !data.historyPage || !data.deferRestore });
        if (data.historyPage && readTranscriptPage) {
          const { historyVersion, events, start, before, context } = await readTranscriptPage(id, entry, { historyVersion: data.historyVersion });
          const model = entry.session?.configOptions?.find(option => option.id === 'model')?.currentValue;
          return actionResult(200, {
            ...conversationMetadata(entry, ['continuation']), historyVersion, init: initializations.get(id), events,
            ...(events ? { historyStart: start, historyBefore: before, contextUsage: readContextUpdate(context, { provider: item.provider, model }) } : {}),
          });
        }
        const historyVersion = entry.historyVersion;
        const value = { ...conversationMetadata(entry), historyVersion, init: initializations.get(id) };
        if (data.historyVersion !== historyVersion) value.events = entry.events;
        // Sent even when the history is not, so the figure never depends on a replay or a view cache.
        const model = entry.session?.configOptions?.find(option => option.id === 'model')?.currentValue;
        value.contextUsage = latestContext(entry.events, { provider: item.provider, model });
        return actionResult(200, value);
      }

      if (command === 'history-sync') {
        await startAcp(item);
        const count = await lifecycle.sync(id);
        return actionResult( 200, { imported: count, sessions: lifecycle.history(id) });
      }

      if (command === 'resume-session') {
        const data = input;
        const entry = await lifecycle.restore(id, data.sessionId);
        return actionResult(200, data.historyPage ? conversationMetadata(entry, ['continuation']) : entry);
      }

      if (command === 'keep-history') {
        const data = input;
        return actionResult( 200, await lifecycle.keep(id, data.sessionId, data.keep));
      }

      if (command === 'archive-session') {
        const data = input;
        return actionResult( 200, await lifecycle.archive(id, data.sessionId || sessions.get(id)));
      }

      if (command === 'delete-session') {
        const data = input;
        return actionResult( 200, await lifecycle.remove(id, data.sessionId, data));
      }

  };
}
