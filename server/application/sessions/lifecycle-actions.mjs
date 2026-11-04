import { actionResult } from '../result.mjs';

export function createSessionLifecycleActions({ sessionService, lifecycle, sessions, startAcp, initializations }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'create') {
        const data = input;
        return actionResult( 200, await sessionService.create(item, data, { clear: variant === 'clear', sessionId: data.sessionId }));
      }
      if (command === 'select-session') { const data = input; const entry = await lifecycle.select(id, data.sessionId, data.connect !== false); return actionResult( 200, { ...entry, init: initializations.get(id) }); }

      if (command === 'history-sync') {
        await startAcp(item);
        const count = await lifecycle.sync(id);
        return actionResult( 200, { imported: count, sessions: lifecycle.history(id) });
      }

      if (command === 'resume-session') {
        const data = input;
        const entry = await lifecycle.restore(id, data.sessionId);
        return actionResult( 200, entry);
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
