import { canJoinPrompt, mergeQueue, queueCommandIds, reservedQueueIds } from '../../shared/policies/queue.js';
import { hasPendingAttachments } from '../../shared/contracts/pending-attachment.js';
import { ApplicationError } from '../../shared/contracts/errors.js';
import { WORK_TEXT_LIMIT } from '../../shared/contracts/work-state.js';

const HISTORY_LIMIT = 1000;

function normalize(entries) {
  if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.id !== 'string' || typeof entry.text !== 'string')) invalidQueue();
  return entries.map(({ editing, batchIds, ...entry }) => entry);
}

function invalidQueue() {
  throw new ApplicationError('队列格式错误', { status: 400, code: 'invalid_input' });
}

export function applyQueueDelta(work, delta) {
  const { base, order, changes } = delta || {};
  for (const ids of [base, order]) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) invalidQueue();
  }
  const rows = new Map(base.map(id => [id, { id }]));
  const before = [...rows.values()];
  for (const entry of normalize(changes)) rows.set(entry.id, entry);
  const desired = order.map(id => rows.get(id) || invalidQueue());
  return mergeQueue(before, desired, work?.queue, [...(work?.queueConsumed || []), ...reservedQueueIds(work)]);
}

// An edit never owns a reservation, even when an older client sends a full snapshot.
export function editedQueue(work, entries, base) {
  const desired = normalize(entries);
  const pending = Array.isArray(base)
    ? mergeQueue(normalize(base), desired, work?.queue, work?.queueConsumed)
    : desired.filter(entry => !work?.queueConsumed?.includes(entry.id));
  const reserved = new Set(reservedQueueIds(work));
  return pending.filter(entry => !reserved.has(entry.id));
}

export function isCompaction(command) {
  return command?.kind === 'compact' || command?.text === '/compact';
}

function commandKind(command) {
  if (isCompaction(command)) return 'compact';
  return command.text.match(/^\/(model|mode|help|clear)(?:\s|$)/)?.[1] || 'prompt';
}

// Only ordinary messages may be joined: a CLI command must open its own message.
export const joinable = canJoinPrompt;

export function nextBatch(queue, editingId) {
  const first = queue[0], entries = [first], seen = new Set([first.id]);
  let length = first.text.length;
  if (joinable(first)) {
    for (const next of queue.slice(1)) {
      if (!joinable(next) || next.id === editingId || hasPendingAttachments(next.text)) break;
      if (!seen.has(next.id)) {
        length += 1 + next.text.length;
        if (length > WORK_TEXT_LIMIT) break;
        entries.push(next);
      }
      seen.add(next.id);
    }
  }
  const ids = entries.map(value => value.id);
  const command = entries.length === 1 ? first : { ...first, batchIds: ids, text: entries.map(value => value.text).join('\n') };
  return { entries, ids, command, pending: queue.filter(value => !seen.has(value.id)) };
}

function recordResults(work, commands, status, error, task) {
  const finishedAt = task?.finishedAt ?? Date.now();
  const previous = work.lastQueueResult;
  const history = work.queueResults || (previous ? [{ id: previous.id, kind: commandKind(previous), status: previous.status, error: previous.error }] : []);
  const updates = new Map();
  for (const command of commands) {
    const kind = commandKind(command);
    for (const id of queueCommandIds(command)) updates.set(id, { id, kind, status, error, startedAt: task?.startedAt, finishedAt });
  }
  work.queueResults = [...history.filter(value => !updates.has(value.id)), ...updates.values()].slice(-HISTORY_LIMIT);
  work.lastQueueResult = { ...commands.at(-1), status, error };
}

export function recordResult(work, command, status, error, task) {
  recordResults(work, [command], status, error, task);
}

// Retire the whole pending batch in one history update. A late editor save
// cannot restore consumed IDs. Reservations still belong to the executor.
export function cancelPending(work) {
  const pending = work?.queue || [];
  if (!pending.length) return 0;
  recordResults(work, pending, 'cancelled');
  consume(work, pending.flatMap(queueCommandIds));
  work.queue = [];
  return pending.length;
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
    const ids = new Set(queueCommandIds(command));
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
