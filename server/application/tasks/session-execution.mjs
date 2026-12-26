import { createSessionRunner } from '../../foundation/task-runner.mjs';
import { sessionReplyStatus, showsSessionActivity } from '../state/queries.mjs';
import { createProviderTurnTracker } from './provider-turns.mjs';

// Native continuations and queued user input compete for the same session slot.
// Resume the provider first, then let the queue re-check whether the slot is free.
export function createSessionExecution({ acquire, publish, publishReply, checkpoint, taskChanged, cancel }) {
  const cancellingPrompts = new Set();
  const promptKey = (id, sid) => `${id}:${sid}`;
  const providerTurns = createProviderTurnTracker({
    keyFor: promptKey,
    currentRunner: () => runner,
    onSettled(key) {
      cancellingPrompts.delete(key);
      checkpoint();
    },
  });
  const runner = createSessionRunner({
    acquire,
    onChange(task) {
      const { profileId, sessionId, status } = task;
      if (task.kind === 'prompt') publish(profileId, 'activity', { sessionId, running: status === 'running' });
      if (showsSessionActivity(task)) publishReply(sessionReplyStatus(task));
      publish(profileId, 'task', task);
      if (status !== 'running') providerTurns.resume(profileId, sessionId);
      taskChanged(task);
    },
  });

  function activeSessionIds(id) {
    return runner.list(id).filter(task => task.kind === 'prompt').map(task => task.sessionId);
  }
  function hasActivePrompt(id, sid) {
    return runner.list(id).some(task => task.kind === 'prompt' && (sid === undefined || task.sessionId === sid));
  }
  async function cancelTask(id, sessionId, taskId) {
    const stopped = await cancel(id, sessionId, taskId);
    if (stopped.status >= 400 && runner.busy(id, sessionId) && stopped.value.code !== 'task_changed') {
      throw new Error(stopped.value.error);
    }
  }
  async function stopReply(id, sessionId) {
    const task = runner.list(id).find(task => task.sessionId === sessionId);
    if (task && ['prompt', 'compact'].includes(task.kind)) {
      await cancelTask(id, sessionId, task.taskId);
    }
    await runner.wait(id, sessionId);
  }

  return {
    runner, promptKey, cancellingPrompts, activeSessionIds, hasActivePrompt,
    trackProviderTurn: providerTurns.track, stopReply, cancelTask,
  };
}
