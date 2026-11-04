import { actionResult } from '../result.mjs';

export function createConnectionActions({ loginProcesses, proxyProcesses, lifecycle, conversations, sessions, startAcp, markDisconnected, publish, stopAcpAndWait, stopChild, initializations }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'start') { const data = input; const target = data.sessionId || sessions.get(id); const result = target ? { init: initializations.get(id), entry: await lifecycle.select(id, target, true) } : await startAcp(item); setTimeout(() => { void lifecycle.cleanup().then(() => lifecycle.cleanupDeletedWorkspaces()).catch(() => {}); }, 1000).unref(); return actionResult( 200, { ...result, init: initializations.get(id), session: target ? conversations.get(id)?.get(target)?.session : undefined }); }

      if (command === 'stop') { await stopAcpAndWait(id); stopChild(proxyProcesses, id); stopChild(loginProcesses, id); markDisconnected(id); publish(id, 'status', { status: 'stopped' }); return actionResult( 200, { ok: true }); }

  };
}
