import { mergeQueue, reservedQueueIds } from '../../shared/policies/queue.js';
import { hasPendingAttachments } from '../../shared/contracts/pending-attachment.js';

const HISTORY_LIMIT = 1000;
const QUEUE_LIMIT = 500;

function normalize(entries) {
  return entries.slice(0, QUEUE_LIMIT)
    .filter(entry => entry && typeof entry.id === 'string' && typeof entry.text === 'string')
    .map(({ editing, batchIds, ...entry }) => ({ ...entry, text: entry.text.slice(0, 200000) }));
}

// An edit never owns a reservation, even when an older client sends a full snapshot.
export function editedQueue(work, entries, base) {
  const desired = normalize(entries);
  const pending = Array.isArray(base)
    ? mergeQueue(normalize(base), desired, work?.queue, work?.queueConsumed)
    : desired.filter(entry => !work?.queueConsumed?.includes(entry.id));
  const reserved = new Set(reservedQueueIds(work));
  return pending.filter(entry => !reserved.has(entry.id)).slice(0, QUEUE_LIMIT);
}

export function isCompaction(command) {
  return command?.kind === 'compact' || command?.text === '/compact';
}

function commandKind(command) {
  if (isCompaction(command)) return 'compact';
  return command.text.match(/^\/(model|mode|help|clear)(?:\s|$)/)?.[1] || 'prompt';
}

// Only ordinary messages may be joined: a CLI command must open its own message.
export function joinable(command) {
  return commandKind(command) === 'prompt' && !command.text.trimStart().startsWith('/');
}

export function nextBatch(queue, editingId) {
  const first = queue[0], entries = [first], seen = new Set([first.id]);
  if (joinable(first)) {
    for (const next of queue.slice(1)) {
      if (!joinable(next) || next.id === editingId || hasPendingAttachments(next.text)) break;
      if (!seen.has(next.id)) entries.push(next);
      seen.add(next.id);
    }
  }
  const ids = entries.map(value => value.id);
  const command = entries.length === 1 ? first : { ...first, batchIds: ids, text: entries.map(value => value.text).join('\n') };
  return { entries, ids, command, pending: queue.filter(value => !seen.has(value.id)) };
}

export function recordResult(work, command, status, error, task) {
  const result = { kind: commandKind(command), status, error, startedAt: task?.startedAt, finishedAt: task?.finishedAt ?? Date.now() };
  const previous = work.lastQueueResult;
  const history = work.queueResults || (previous ? [{ id: previous.id, kind: commandKind(previous), status: previous.status, error: previous.error }] : []);
  const ids = new Set(command.batchIds || [command.id]);
  work.queueResults = [...history.filter(value => !ids.has(value.id)), ...Array.from(ids, id => ({ ...result, id }))].slice(-HISTORY_LIMIT);
  work.lastQueueResult = { ...command, status, error };
}

export function consume(work, ids) {
  work.queueConsumed = [...new Set([...(work.queueConsumed || []), ...ids])].slice(-HISTORY_LIMIT);
}

export function recoverReservations(work) {
  // The persisted reservation predates the provider call. Losing the
  // process leaves no reliable way to tell how far that call progressed.
  for (const slot of ['queueRunning', 'queueSteering']) {
    const command = work?.[slot];
    if (!command) continue;
    const ids = new Set(command.batchIds || [command.id]);
    work.queue = (work.queue || []).filter(value => !ids.has(value.id));
    consume(work, ids);
    recordResult(work, command, 'unconfirmed', '应用重启，原任务结果待核实');
    work[slot] = null;
  }
}

export function queueTask(work, profileId, sessionId, taskId) {
  const retained = work.queueResults?.find(result => result.id === taskId);
  const result = retained || (work.lastQueueResult?.id === taskId ? work.lastQueueResult : null);
  const running = [work.queueRunning, work.queueSteering].find(value => value?.id === taskId || value?.batchIds?.includes(taskId));
  const command = result || running || work.queue?.find(command => command.id === taskId);
  if (!command) return null;
  const kind = retained?.kind || commandKind(command);
  return { taskId, profileId, sessionId, kind, status: result?.status || (running ? 'running' : 'queued'), startedAt: result?.startedAt, finishedAt: result?.finishedAt, error: result?.error };
}
