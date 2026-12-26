import { hasPendingAttachments } from '../../../shared/contracts/pending-attachment.js';
import { createModeService } from '../tasks/mode.mjs';
import { appendHistory } from '../../domain/history.mjs';
import { randomUUID } from 'node:crypto';
import { ApplicationError, RESULT_UNCONFIRMED } from '../../../shared/contracts/errors.js';
import { latestContext } from '../../../shared/policies/context-usage/index.js';
import { cancelPending, consume, isCompaction, joinable, nextBatch, queueTask, recordResult, recoverReservations } from '../../domain/queue.mjs';
import { createQueueExecutor } from './executor.mjs';

const STEER_RETRY_MS = 700, STEER_RETRY_LIMIT = 8;

// Queue execution has one owner on the server. No browser callback consumes entries.
export function createQueueService({
  onIdle, editLeaseMs = 180_000, cliThreshold = () => 80, steer, runner, instances, conversations, lifecycle,
  modelService, compactService, promptService, sessionService, rpc, operation = () => undefined,
  saveConversations, publish, reconnectSession, startAcp,
  modeService = createModeService({ runner, conversations, lifecycle, reconnectSession, rpc }),
}) {
  const controllers = new Map(), versions = new Map(), profiles = new Map();
  const generation = randomUUID();
  let revision = 0;
  const { applyPending, execute } = createQueueExecutor({
    modelService, compactService, promptService, sessionService, modeService, operation, publish, persist,
  });
  const keyFor = (id, sid) => `${id}:${sid}`;
  const get = (id, sid) => conversations.get(id)?.get(sid);
  function requireSession(id, sid, allowArchived = false) {
    const entry = get(id, sid);
    if (!entry || (!allowArchived && entry.archivedAt)) throw new ApplicationError('会话已关闭或不存在，请重新选择会话', { status: 404, code: 'session_unavailable' });
    return entry;
  }
  function owns(id, sid, control) {
    return control && controllers.get(keyFor(id, sid)) === control && get(id, sid) === control.entry && !control.entry.archivedAt;
  }
  function state(id, sid, allowArchived = false) {
    const key = keyFor(id, sid);
    const entry = requireSession(id, sid, allowArchived);
    const previous = controllers.get(key);
    if (previous && previous.entry !== entry) drop(id, sid);
    if (!controllers.has(key)) {
      const control = { entry, enabled: entry.workState?.queueEnabled !== false, draining: false, pauseReason: pausedReason(entry.workState), editing: false, editingId: null, editToken: null, wake: null, pendingAutoCompact: null };
      controllers.set(key, control);
      if (!profiles.has(id)) profiles.set(id, new Map());
      profiles.get(id).set(sid, control);
    }
    return controllers.get(key);
  }
  // Recover ambiguous reservations durably before allowing any new dispatch.
  async function start() {
    const ready = [];
    let changed = false;
    for (const [id, sessions] of conversations) {
      if (!instances.has(id) || instances.get(id).archived) continue;
      for (const [sid, entry] of sessions) {
        const work = entry.workState;
        if (work?.queueRunning || work?.queueSteering) {
          recoverReservations(work);
          work.revision = (work.revision || 0) + 1;
          changed = true;
        }
        if (!entry.archivedAt && work?.queueEnabled !== false && work?.queue?.length) ready.push([id, sid]);
      }
    }
    if (changed) await saveConversations();
    for (const [id, sid] of ready) waitForLifecycle(id, sid, state(id, sid));
  }
  function pausedReason(work) {
    return work?.queueEnabled === false ? work.queuePauseReason || 'user' : null;
  }
  function drop(id, sid) {
    const control = controllers.get(keyFor(id, sid));
    clearTimeout(control?.wake); clearTimeout(control?.editLease);
    controllers.delete(keyFor(id, sid));
    const profile = profiles.get(id);
    profile?.delete(sid);
    if (!profile?.size) profiles.delete(id);
  }
  function snapshot(id, sid) {
    const entry = get(id, sid), active = controllers.get(keyFor(id, sid));
    const control = active?.entry === entry ? active : null;
    const workState = entry?.workState || {};
    return { generation, revision: versions.get(id)?.get(sid) || 0, sessionId: sid,
      enabled: control?.enabled ?? workState.queueEnabled !== false, draining: Boolean(control?.draining || control?.steering),
      pauseReason: control?.pauseReason || pausedReason(workState), workState };
  }
  function emit(id, sid) {
    if (!versions.has(id)) versions.set(id, new Map());
    versions.get(id).set(sid, ++revision);
    publish(id, 'queue', snapshot(id, sid));
  }
  async function persist(id, sid) {
    const entry = get(id, sid);
    if (!entry) return;
    entry.workState ||= {};
    entry.workState.revision = (entry.workState.revision || 0) + 1;
    const control = controllers.get(keyFor(id, sid));
    await saveConversations();
    if (get(id, sid) === entry && controllers.get(keyFor(id, sid)) === control) emit(id, sid);
  }
  function editingNext(control, entry) {
    return control.editing && (!control.editingId || entry?.workState?.queue?.[0]?.id === control.editingId);
  }
  function waitForLifecycle(id, sid, control) {
    // This only waits for a local lock; it never queries or resends to a provider.
    if (control.wake) return;
    control.wake = setTimeout(() => {
      control.wake = null;
      if (owns(id, sid, control)) void drain(id, sid, control);
    }, 250).unref();
  }
  // An open editor renews its lock. A page that was reloaded or crashed cannot, so its lock lapses.
  function leaseEdit(id, sid, control) {
    clearTimeout(control.editLease);
    control.editLease = setTimeout(() => {
      if (owns(id, sid, control) && control.editing) finishEditing(id, sid, control.editToken);
    }, editLeaseMs).unref();
  }
  function renewEditing(id, sid, commandId = null, editToken = null) {
    const control = state(id, sid);
    // The lock is gone after a restart or a long sleep; the editor is still open, so take it again.
    if (!control.editing) pause(id, sid, 'editing', commandId, editToken);
    else if (control.editToken === editToken) leaseEdit(id, sid, control);
  }
  function pause(id, sid, reason = 'user', commandId = null, editToken = null) {
    const control = state(id, sid, reason === 'user');
    const entry = control.entry;
    if (entry.workState) delete entry.workState.queueRetryAt;
    if (reason === 'editing') {
      control.editingId = commandId; control.editToken = editToken;
      control.editing = true;
      leaseEdit(id, sid, control);
      if (control.enabled) control.pauseReason = editingNext(control, entry) ? 'editing' : null;
    } else {
      control.enabled = false; control.pauseReason = 'user';
      entry.workState ||= {};
      entry.workState.queueEnabled = false;
      delete entry.workState.queuePauseReason;
    }
    emit(id, sid);
  }
  function pauseProfile(id) {
    for (const [sid, entry] of conversations.get(id) || []) {
      if (entry.archivedAt) continue;
      const work = entry.workState;
      // Visiting a session creates a controller. That alone must never turn a
      // disconnect into a persistent pause for its future work.
      if (work?.queueEnabled !== false && (work?.queue?.length || work?.queueRunning || work?.queueSteering ||
          work?.pendingModelOptions || entry.expertQueue?.length || busy(id, sid))) pause(id, sid);
    }
  }
  function clearPending(id, sid, clearDelegations) {
    const entry = requireSession(id, sid);
    if (state(id, sid).editing) throw new ApplicationError('正在编辑待发消息，请结束编辑后再清空');
    // Keep the two pending lists together. A failed delegation check must
    // leave user work intact, and no newly freed item may start in between.
    const bot = clearDelegations(entry);
    return { bot, user: cancelPending(entry.workState) };
  }
  function resume(id, sid) {
    const entry = requireSession(id, sid);
    const control = state(id, sid);
    if (entry.workState) delete entry.workState.queueRetryAt;
    control.enabled = true; control.pauseReason = null;
    entry.workState ||= {}; entry.workState.queueEnabled = true; delete entry.workState.queuePauseReason;
    emit(id, sid);
    void drain(id, sid, control);
    return snapshot(id, sid);
  }
  function finishEditing(id, sid, editToken = null) {
    const control = state(id, sid);
    if (control.editToken !== editToken) return snapshot(id, sid);
    clearTimeout(control.editLease);
    control.editing = false; control.editingId = null; control.editToken = null;
    if (control.pauseReason === 'editing') control.pauseReason = null;
    emit(id, sid);
    if (control.enabled) void drain(id, sid, control);
    return snapshot(id, sid);
  }
  function evaluateAutoCompaction(task, control) {
    if (task.kind !== 'prompt' || task.status !== 'succeeded' || task.result?.stopReason !== 'end_turn' || task.result.compacted === true) return false;
    const item = instances.get(task.profileId), entry = get(task.profileId, task.sessionId);
    const work = entry?.workState;
    if (!item || !entry || entry.archivedAt || !work?.autoCompact) return false;
    if (control.lastEvaluatedAutoCompactTaskId === task.taskId) return false;
    if (!operation(item.id, 'compact', task.sessionId)) return false;
    const model = entry.session?.configOptions?.find(option => option.id === 'model')?.currentValue;
    const context = latestContext(entry.events, { provider: item.provider, model });
    if (context?.percentage == null) {
      // The reply ended, but the usage update has not arrived yet. Keep the
      // decision pending; missing data is not a rejection condition.
      control.pendingAutoCompact = { task, waitingFor: 'usage' };
      return false;
    }
    control.pendingAutoCompact = null;
    control.lastEvaluatedAutoCompactTaskId = task.taskId;
    // This is the only usage-based rejection: the latest context is within
    // the configured limit. Round exactly as the displayed percentage does.
    if (Math.round(context.percentage * 10) / 10 < cliThreshold(item.provider)) return false;
    if (isCompaction(work.queueRunning) || work.queue?.some(isCompaction)) {
      // A manual or automatic compression already owns this decision. Wait for
      // it to finish; that completed compression is then the previous action.
      control.pendingAutoCompact = { task, waitingFor: 'compaction' };
      return false;
    }
    work.queue = [{ id: randomUUID(), kind: 'compact', text: '压缩', autoCompact: true }, ...(work.queue || [])];
    return true;
  }
  function scheduleCompaction(task, control) {
    // The active drain persists any inserted command before dispatch.
    const inserted = evaluateAutoCompaction(task, control);
    if (!inserted || control.draining) return false;
    const { profileId: id, sessionId: sid } = task;
    void persist(id, sid).then(() => drain(id, sid, control)).catch(error => {
      publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败：${error.message}` });
    });
    return true;
  }
  function contextChanged(id, sid) {
    const control = controllers.get(keyFor(id, sid));
    if (control?.pendingAutoCompact?.waitingFor === 'usage') scheduleCompaction(control.pendingAutoCompact.task, control);
  }
  // Explicit bot queues never enter the user batch or automatic steer path.
  // Offer a slot only after normal work, including reservations, has drained.
  function notifyWork(id, sid, modelChanged) {
    const control = state(id, sid);
    if (modelChanged) control.modelRequest = control.entry.workState?.pendingModelOptions;
    emit(id, sid);
    if (modelChanged) requestIdle(id, sid);
  }
  function requestIdle(id, sid) {
    if (!onIdle) return;
    const entry = get(id, sid);
    if (!entry || entry.archivedAt || (!entry.expertQueue?.length && !controllers.get(keyFor(id, sid))?.modelRequest)) return;
    const control = state(id, sid);
    const work = entry.workState;
    if (!control.enabled || control.draining || control.steering || runner.busy(id, sid) ||
        work?.queue?.length || work?.queueRunning || work?.queueSteering) return;
    if (lifecycle.isLocked(id, sid)) return waitForLifecycle(id, sid, control);
    if (work?.pendingModelOptions && (control.modelRequest === work.pendingModelOptions || entry.expertQueue?.length)) {
      void drain(id, sid, control);
    } else if (entry.expertQueue?.length) onIdle(entry);
  }
  function taskChanged(task) {
    if (task.status === 'running') return;
    const entry = get(task.profileId, task.sessionId);
    if (!entry || entry.archivedAt) return;
    const control = state(task.profileId, task.sessionId);
    if (task.kind === 'compact' && control?.pendingAutoCompact) {
      // Whether it succeeded or failed, the latest action was a compression
      // attempt. That is the other explicit rejection condition.
      control.lastEvaluatedAutoCompactTaskId = control.pendingAutoCompact.task.taskId;
      control.pendingAutoCompact = null;
    }
    if (!control || scheduleCompaction(task, control)) return;
    // A CLI terminal result is not a user stop. Only the explicit stop action
    // records that intent; all other results hand off to the next pending item.
    if (!control.enabled || control.draining) return;
    if (!entry.workState?.queue?.length) return requestIdle(task.profileId, task.sessionId);
    queueMicrotask(() => { void drain(task.profileId, task.sessionId, control); });
  }
  async function steerPending(item, sid, entry, control) {
    const id = item.id, first = entry.workState.queue[0];
    if (!joinable(first) ||
        editingNext(control, entry) || hasPendingAttachments(first.text) ||
        lifecycle.isLocked(id, sid) || !operation(id, 'steer', sid)) return;
    const active = () => runner.list(id).find(task => task.sessionId === sid && task.kind === 'prompt');
    const turn = active();
    const retry = control.steerRetry;
    if (retry && (retry.turn !== turn?.taskId || retry.head !== first.id)) control.steerRetry = null;
    if (control.steerRetry?.until > Date.now()) return;
    if (!turn || (control.rejectedTurn === turn.taskId && control.rejectedHead === first.id)) return;
    const { command, entries, ids, pending } = nextBatch(entry.workState.queue, control.editingId);
    const canSend = () => control.enabled && owns(id, sid, control) &&
      !lifecycle.isLocked(id, sid) && active()?.taskId === turn.taskId;
    const pendingHeadId = pending[0]?.id;
    control.steering = true;
    entry.workState.queue = pending;
    entry.workState.queueSteering = command;
    let restore = true;
    try {
      await persist(id, sid);
      if (!canSend()) return;
      let response;
      try {
        response = await steer(item, { sessionId: sid, text: command.text }, canSend, false, command);
      } catch (error) {
        response = { value: { error: error.message } };
      }
      // The provider may not be ready right after a turn starts: retry briefly instead of
      // leaving the message queued for the whole turn.
      if (response.value.code === 'steer_rejected' && response.value.retryable && canSend()) {
        const retry = control.steerRetry ??= { turn: turn.taskId, head: first.id, count: 0 };
        if (++retry.count <= STEER_RETRY_LIMIT) {
          retry.until = Date.now() + STEER_RETRY_MS;
          setTimeout(() => {
            // The timer can fire just before the wall clock reaches the deadline, so it lifts the wait itself.
            retry.until = 0;
            if (owns(id, sid, control)) void drain(id, sid, control);
          }, STEER_RETRY_MS).unref();
          return;
        }
      }
      if (['steer_rejected', 'attachment_not_ready'].includes(response.value.code)) {
        control.rejectedTurn = turn.taskId;
        control.rejectedHead = first.id;
        return;
      }
      restore = false;
      control.steerRetry = null;
      const work = entry.workState;
      consume(work, ids);
      const confirmed = response.status === 200;
      const error = confirmed ? undefined : '插话接收结果待核实，未自动重发：' + response.value.error;
      recordResult(work, command, confirmed ? 'succeeded' : 'unconfirmed', error);
      if (error) publish(id, 'queue-attention', { sessionId: sid, message: error });
    } catch (error) {
      control.rejectedTurn = turn.taskId;
      control.rejectedHead = first.id;
      publish(id, 'queue-attention', { sessionId: sid, message: error.message });
    } finally {
      entry.workState.queueSteering = null;
      if (restore) {
        const queue = entry.workState.queue ||= [];
        // A turn can finish and schedule auto-compaction during the RPC.
        const priority = queue[0]?.autoCompact && queue[0].id !== pendingHeadId;
        queue.splice(priority ? 1 : 0, 0, ...entries);
      }
      try {
        if (owns(id, sid, control)) await persist(id, sid);
      } catch (error) {
        publish(id, 'queue-attention', { sessionId: sid, message: error.message });
      }
      control.steering = false;
      if (owns(id, sid, control)) {
        emit(id, sid);
        if (control.enabled && entry.workState.queue?.length) void drain(id, sid, control);
        else requestIdle(id, sid);
      }
    }
  }
  // Both ordinary and delegated sends must pass the same connection and
  // model checks. Recheck ownership after every asynchronous boundary.
  async function prepare(item, sid, control) {
    const { id } = item, { entry } = control;
    const ready = () => owns(id, sid, control) && control.enabled && !lifecycle.isLocked(id, sid);
    if (!ready()) return false;
    if (entry.disconnected) {
      await startAcp(item);
      if (!ready()) return false;
      await reconnectSession(id, entry);
      if (!ready()) return false;
    }
    const choice = entry.workState?.pendingModelOptions;
    await applyPending(item, sid, entry);
    if (control.modelRequest === choice) control.modelRequest = null;
    return ready() && !entry.workState?.pendingModelOptions;
  }
  function preflightFailed(id, entry, error) {
    const sid = entry.sessionId;
    if (get(id, sid) !== entry || entry.archivedAt || lifecycle.isLocked(id, sid)) return;
    const control = state(id, sid);
    if (!control.enabled) return;
    const work = entry.workState ||= {};
    control.enabled = work.queueEnabled = false;
    control.pauseReason = work.queuePauseReason = 'preflight';
    emit(id, sid);
    publish(id, 'queue-attention', { sessionId: sid, message: `队列已暂停，待发内容已保留：${error.message}` });
  }
  async function drain(id, sid, control) {
    if (!owns(id, sid, control) || !control.enabled || control.steering) return;
    const item = instances.get(id), entry = control.entry;
    // A queued prompt can itself be the active turn. Its drain owns queueRunning
    // until completion, so steering uses an independent, durable reservation.
    if (runner.busy(id, sid)) {
      if (steer && entry?.workState?.queue?.length && item && !entry.archivedAt) {
        await steerPending(item, sid, entry, control);
      }
      return;
    }
    if (control.draining) return;
    control.draining = true;
    let unavailable = false;
    try {
      while (owns(id, sid, control) && control.enabled && !control.steering && item && !runner.busy(id, sid)) {
        if (lifecycle.isLocked(id, sid)) {
          waitForLifecycle(id, sid, control);
          break;
        }
        const first = entry.workState?.queue?.[0];
        if (!first) {
          const choice = entry.workState?.pendingModelOptions;
          if (choice && (control.modelRequest === choice || entry.expertQueue?.length)) {
            try { await prepare(item, sid, control); }
            catch (error) {
              if (!owns(id, sid, control) || !control.enabled || entry.workState.pendingModelOptions !== choice) break;
              if (entry.expertQueue?.length || entry.workState.queue?.length) preflightFailed(id, entry, error);
              else {
                control.modelRequest = entry.workState.pendingModelOptions = null;
                publish(id, 'queue-attention', { sessionId: sid, message: '切换设置失败：' + error.message });
              }
            }
          }
          if (control.pauseReason === 'attachment') control.pauseReason = null;
          break;
        }
        if (editingNext(control, entry)) {
          if (!control.pauseReason) control.pauseReason = 'editing';
          break;
        }
        if (hasPendingAttachments(first.text)) {
          control.pauseReason = 'attachment';
          break;
        }
        if (control.pauseReason === 'attachment') control.pauseReason = null;
        // Reserve before awaiting anything: queue contains pending work only.
        const { command, entries, ids, pending } = nextBatch(entry.workState.queue, control.editingId);
        entry.workState.queue = pending;
        entry.workState.queueRunning = command;
        let consumed = false, dispatching = false;
        const accepted = () => {
          if (consumed) return;
          consumed = true;
          consume(entry.workState, ids);
        };
        try {
          try { await persist(id, sid); }
          catch (error) {
            unavailable = true;
            publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败，等待重试：${error.message}` });
            break; // No dispatch: finally restores this item without consuming it.
          }
          if (!await prepare(item, sid, control) || !owns(id, sid, control) || !control.enabled || lifecycle.isLocked(id, sid)) break;
          dispatching = true;
          const completed = await execute(item, sid, entry, command, accepted, control);
          accepted();
          const task = runner.get?.(id, sid, command.id);
          const status = task?.status || (typeof completed === 'string' ? completed : completed ? 'succeeded' : 'stopped');
          recordResult(entry.workState, command, status, task?.error, task);
        } catch (error) {
          if (!owns(id, sid, control) || (!consumed && lifecycle.isLocked(id, sid))) break;
          if (!dispatching) {
            preflightFailed(id, entry, error);
            break;
          }
          // This item gets one attempt. Keep its failure visible, consume it,
          // and advance without resubmitting the failed request.
          accepted();
          const unconfirmed = error.code === RESULT_UNCONFIRMED;
          recordResult(entry.workState, command, unconfirmed ? 'unconfirmed' : 'failed', error.message, runner.get?.(id, sid, command.id));
          const packet = { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: unconfirmed ? error.message : `请求失败：${error.message}` } } };
          appendHistory(entry, packet); publish(id, 'acp-update', packet);
        } finally {
          entry.workState.queueRunning = null;
          // A user stop before dispatch restores the unsent item.
          if (!consumed) entry.workState.queue = [...entries, ...(entry.workState.queue || []).filter(value => !ids.includes(value.id))];
        }
      }
    } catch (error) {
      unavailable = true;
      publish(id, 'queue-attention', { sessionId: sid, message: `队列暂不可执行：${error.message}` });
    } finally {
      if (owns(id, sid, control)) {
        try { await persist(id, sid); } catch (error) {
          if (owns(id, sid, control)) publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败：${error.message}` });
        }
      }
      control.draining = false;
      if (owns(id, sid, control)) {
        emit(id, sid);
        // Keep the controller through persistence so a concurrent resume can reuse it.
        const next = entry.workState?.queue?.[0];
        if (!next) requestIdle(id, sid);
        const waitingForAttachment = control.pauseReason === 'attachment' && hasPendingAttachments(next?.text);
        if (item && control.enabled && next && !entry.archivedAt && !editingNext(control, entry) && !waitingForAttachment && !runner.busy(id, sid)) {
          if (unavailable || lifecycle.isLocked(id, sid)) waitForLifecycle(id, sid, control);
          else queueMicrotask(() => { void drain(id, sid, control); });
        }
      }
    }
  }
  function workChanged(id, sid) {
    const entry = get(id, sid);
    if (!entry || entry.archivedAt) return;
    const control = state(id, sid);
    emit(id, sid);
    if (control.enabled) void drain(id, sid, control);
  }
  function busy(id, sid) {
    const profile = profiles.get(id);
    if (sid) { const control = profile?.get(sid); return Boolean((control?.draining || control?.steering) && !control.lifecycleIntent); }
    for (const control of profile?.values() || []) if ((control.draining || control.steering) && !control.lifecycleIntent) return true;
    return false;
  }
  function forget(id, sid) {
    for (const [sessionId, control] of profiles.get(id) || []) if (!sid || sessionId === sid) { control.enabled = false; drop(id, sessionId); }
    if (sid) { versions.get(id)?.delete(sid); if (!versions.get(id)?.size) versions.delete(id); }
    else versions.delete(id);
  }
  function getTask(profileId, sessionId, taskId) {
    if (!taskId || !sessionId || !get(profileId, sessionId)) return null;
    return queueTask(get(profileId, sessionId).workState || {}, profileId, sessionId, taskId);
  }
  function list(id) {
    const queues = [];
    for (const [sid, entry] of conversations.get(id) || []) {
      if (entry.archivedAt) continue;
      const { workState, ...runtime } = snapshot(id, sid);
      queues.push({ ...runtime, workRevision: workState.revision || 0, result: workState.lastQueueResult });
    }
    return queues;
  }
  return { start, requireSession, notifyWork, requestIdle, workChanged, saveControl: persist, preflightFailed, clearPending, resume, pause, pauseProfile, finishEditing, renewEditing, snapshot, taskChanged, contextChanged, busy, forget, list, getTask };
}
