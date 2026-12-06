import { actionResult } from '../result.mjs';

export function createConnectionActions({ loginProcesses, proxyProcesses, lifecycle, conversations, sessions, startAcp, abortStart, queueService, codexLogin, compactWaiters, rejectPending, markDisconnected, publish, stopAcpAndWait, stopChild, initializations }) {
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'start') { const data = input; const target = data.sessionId || sessions.get(id); const result = target ? { init: initializations.get(id), entry: await lifecycle.select(id, target, true) } : await startAcp(item); setTimeout(() => { void lifecycle.cleanup().then(() => lifecycle.cleanupDeletedWorkspaces()).catch(() => {}); }, 1000).unref(); return actionResult( 200, { ...result, init: initializations.get(id), session: target ? conversations.get(id)?.get(target)?.session : undefined }); }

      if (command === 'stop') {
        abortStart?.(id, '已手动断开');
        queueService?.pauseProfile?.(id);
        stopChild(proxyProcesses, id);
        if (item?.provider === 'codex') void codexLogin?.cancel(id).catch(() => {});
        stopChild(loginProcesses, id);
        for (const [key, settle] of compactWaiters || []) if (key.startsWith(`${id}:`)) settle({ status: 'unconfirmed', error: '连接已手动断开' });
        rejectPending?.(id, new Error('连接已手动断开'));
        await stopAcpAndWait(id);
        markDisconnected(id);
        publish(id, 'status', { status: 'stopped', loginPending: false });
        return actionResult( 200, { ok: true });
      }

  };
}
