// Runtime flags belong to conversations. Visible state is only a projection.
export function createSessionActivity(state, currentKey) {
  const entries = new Map();
  const defaults = { busy: false, replyPending: false, cancelRequested: false, applyingModelOptions: false, compacting: false, compactStartedAt: 0, queueMayContinue: false, queueDraining: false };
  function activityFor(key = currentKey()) {
    if (!entries.has(key)) entries.set(key, { ...defaults });
    return entries.get(key);
  }
  for (const field of Object.keys(defaults)) Object.defineProperty(state, field, {
    get: () => activityFor()[field], set: value => { activityFor()[field] = value; },
  });
  return { entries, activityFor };
}

// A delayed local HTTP completion must not clear a newer server-owned task.
export function restoreRunningTask(activity) {
  if (!activity.serverTask) return;
  activity.busy = true;
  activity.replyPending = activity.serverTask.kind === 'prompt';
  activity.compacting = activity.serverTask.kind === 'compact';
}

// Task snapshots, rather than HTTP polling, own the visible operation phase.
export function acceptTaskActivity(activity, task, now = performance.now()) {
  if (task.status !== 'running' && activity.serverTask && activity.serverTask.taskId !== task.taskId) return false;
  if (task.status === 'running') activity.serverTask = task;
  else if (activity.serverTask?.taskId === task.taskId) activity.serverTask = null;
  if (!(task.kind === 'prompt' && activity.localRequest)) {
    activity.busy = task.status === 'running';
    activity.replyPending = task.kind === 'prompt' && task.status === 'running';
  }
  const compacting = task.kind === 'compact' && task.status === 'running';
  if (compacting && !activity.compacting) activity.compactStartedAt = now;
  activity.compacting = compacting;
  if (!compacting) activity.compactStartedAt = 0;
  activity.lastTaskStatus = task.status;
  if (['failed', 'cancelled', 'unconfirmed'].includes(task.status)) activity.queueMayContinue = false;
  return true;
}

export function finishCompactionActivity(activity) {
  activity.compacting = false;
  activity.compactStartedAt = 0;
  if (activity.serverTask?.kind === 'compact') activity.serverTask = null;
}
