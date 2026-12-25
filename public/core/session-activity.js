// Runtime flags belong to conversations. Visible state is only a projection.
export function createSessionActivity(state, currentKey, { maxIdleEntries = 64 } = {}) {
  const entries = new Map();
  const defaults = { busy: false, replyPending: false, cancelRequested: false, cancelForceReady: false, applyingModelOptions: false, compacting: false, compactStartedAt: 0, queueMayContinue: true, queuePauseReason: null, queueDraining: false };
  function release(key) {
    clearTimeout(entries.get(key)?.cancelForceTimer);
    entries.delete(key);
  }
  function activityFor(key = currentKey()) {
    const activity = entries.get(key) || { ...defaults };
    // Map order tracks recent use. Keep live operations and the current view
    // pinned, since their outstanding callbacks still own this record.
    entries.delete(key);
    entries.set(key, activity);
    let idle = 0;
    for (const [candidate, record] of [...entries].reverse()) {
      if (candidate === key || candidate === currentKey() || record.busy || record.localRequest
        || record.applyingModelOptions || record.serverTask || record.queueDraining) continue;
      if (++idle > maxIdleEntries) release(candidate);
    }
    return activity;
  }
  for (const field of Object.keys(defaults)) Object.defineProperty(state, field, {
    get: () => activityFor()[field], set: value => { activityFor()[field] = value; },
  });
  return { entries, activityFor, release };
}

// A stopped CLI ends everything its conversations were doing.
export function stopProfileActivity(entries, profileId) {
  for (const [key, activity] of entries) {
    if (!key.startsWith(`${profileId}:`)) continue;
      clearTimeout(activity.cancelForceTimer);
      activity.cancelForceTimer = null;
      activity.serverTask = null;
      activity.busy = false;
      activity.replyPending = false;
      activity.compacting = false;
      activity.cancelRequested = false;
      activity.cancelForceReady = false;
      activity.queueDraining = false;
  }
}

// A delayed local HTTP completion must not clear a newer server-owned task.
export function restoreRunningTask(activity) {
  if (!activity.serverTask) return;
  activity.busy = true;
  activity.replyPending = activity.serverTask.kind === 'prompt';
  activity.compacting = activity.serverTask.kind === 'compact';
}

// Task snapshots, rather than HTTP polling, own the visible operation phase.
export function acceptTaskActivity(activity, task, now = Date.now()) {
  if (task.status !== 'running' && activity.serverTask && activity.serverTask.taskId !== task.taskId) return false;
  if (task.status !== 'running' || activity.serverTask?.taskId !== task.taskId) {
    activity.cancelRequested = false;
    activity.cancelForceReady = false;
    clearTimeout(activity.cancelForceTimer);
    activity.cancelForceTimer = null;
  }
  if (task.status === 'running') activity.serverTask = task;
  else if (activity.serverTask?.taskId === task.taskId) activity.serverTask = null;
  if (task.kind === 'prompt') activity.lastDialogueAt = now;
  // Task snapshots are the server's authoritative execution state. A prompt's
  // HTTP request can settle after its task event (or remain stuck), so it must
  // not keep the UI busy once the server has reported a terminal status.
  activity.busy = task.status === 'running';
  activity.replyPending = task.kind === 'prompt' && task.status === 'running';
  const compacting = task.kind === 'compact' && task.status === 'running';
  if (compacting) activity.compactStartedAt = Number.isFinite(task.startedAt) ? task.startedAt : activity.compactStartedAt || now;
  activity.compacting = compacting;
  if (!compacting) activity.compactStartedAt = 0;
  activity.lastTaskStatus = task.status;
  return true;
}

export function finishCompactionActivity(activity) {
  activity.compacting = false;
  activity.compactStartedAt = 0;
  if (activity.serverTask?.kind === 'compact') activity.serverTask = null;
}
