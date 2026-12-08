import { conversationMetadata } from '../../domain/conversation-record.mjs';
import { actionResult } from '../result.mjs';

export function createConnectionActions({ loginProcesses, proxyProcesses, lifecycle, conversations, sessions, startAcp, abortStart, queueService, codexLogin, compactWaiters, rejectPending, markDisconnected, publish, stopAcpAndWait, stopChild, initializations }) {
  let cleanupTimer;
  function scheduleCleanup() {
    if (cleanupTimer) return;
    cleanupTimer = setTimeout(() => {
      cleanupTimer = undefined;
      void lifecycle.cleanup().then(() => lifecycle.cleanupDeletedWorkspaces()).catch(() => {});
    }, 1500);
    cleanupTimer.unref();
  }
  return async ({ operation: command, input = {}, query = new URLSearchParams(), id, variant, item }) => {
      if (command === 'start') {
        if (input.accountOnly) {
          const result = await startAcp(item);
          scheduleCleanup();
          return actionResult(200, { ...result, init: initializations.get(id) });
        }
        const target = input.sessionId || sessions.get(id);
        const entry = target ? await lifecycle.select(id, target, true) : undefined;
        const result = target ? { entry: input.metadataOnly ? conversationMetadata(entry, ['continuation']) : entry } : await startAcp(item);
        scheduleCleanup();
        return actionResult(200, { ...result, init: initializations.get(id), session: entry?.session });
      }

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
