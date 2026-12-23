import { hasPendingAttachments } from '../../../shared/contracts/pending-attachment.js';
import { createModeService } from '../tasks/mode.mjs';
import { appendHistory } from '../../domain/history.mjs';
import { randomUUID } from 'node:crypto';
import { ApplicationError, RESULT_UNCONFIRMED } from '../../../shared/contracts/errors.js';
import { latestContext } from '../../../shared/policies/context-usage/index.js';
import { cliCommands } from '../../../shared/policies/commands.js';

function commandKind(command) {
  if (command.kind === 'compact' || command.text === '/compact') return 'compact';
  return command.text.match(/^\/(model|mode|help|clear)(?:\s|$)/)?.[1] || 'prompt';
}

// Only ordinary messages may be joined: a CLI command must open its own message.
function joinable(command) {
  return commandKind(command) === 'prompt' && !command.text.trimStart().startsWith('/');
}

function nextBatch(queue, control) {
  const first = queue[0], entries = [first], seen = new Set([first.id]);
  if (joinable(first)) {
    for (const next of queue.slice(1)) {
      if (!joinable(next) || next.id === control.editingId || hasPendingAttachments(next.text)) break;
      if (!seen.has(next.id)) entries.push(next);
      seen.add(next.id);
    }
  }
  const ids = entries.map(value => value.id);
  const command = entries.length === 1 ? first : { ...first, batchIds: ids, text: entries.map(value => value.text).join('\n') };
  return { entries, ids, command, pending: queue.filter(value => !seen.has(value.id)) };
}

const STEER_RETRY_MS = 700, STEER_RETRY_LIMIT = 8;

function recordResult(work, command, status, error, task) {
  const result = { kind: commandKind(command), status, error, startedAt: task?.startedAt, finishedAt: task?.finishedAt ?? Date.now() };
  const previous = work.lastQueueResult;
  const history = work.queueResults || (previous ? [{ id: previous.id, kind: commandKind(previous), status: previous.status, error: previous.error }] : []);
  const ids = new Set(command.batchIds || [command.id]);
  work.queueResults = [...history.filter(value => !ids.has(value.id)), ...Array.from(ids, id => ({ ...result, id }))].slice(-1000);
  work.lastQueueResult = { ...command, status, error };
}

// Queue execution has one owner on the server. No browser callback consumes entries.
export function createQueueService({ editLeaseMs = 180_000, cliThreshold = () => 80, steer, runner, instances, conversations, lifecycle, modelService, compactService, promptService, sessionService, rpc, operation = () => undefined, saveConversations, publish, reconnectSession, startAcp, modeService = createModeService({ runner, conversations, lifecycle, reconnectSession, rpc }) }) {
  const controllers = new Map(), versions = new Map(), profiles = new Map();
  const generation = randomUUID();
  let revision = 0;
  const keyFor = (id, sid) => `${id}:${sid}`;
  const get = (id, sid) => conversations.get(id)?.get(sid);
  function state(id, sid) {
    const key = keyFor(id, sid);
    if (!controllers.has(key)) {
      const entry = get(id, sid);
      // The persisted reservation predates the provider call. Losing the
      // process leaves no reliable way to tell how far that call progressed.
      for (const slot of ['queueRunning', 'queueSteering']) {
        const work = entry?.workState, command = work?.[slot];
        if (!command) continue;
        const ids = new Set(command.batchIds || [command.id]);
        work.queue = (work.queue || []).filter(value => !ids.has(value.id));
        work.queueConsumed = [...new Set([...(work.queueConsumed || []), ...ids])].slice(-1000);
        recordResult(work, command, 'unconfirmed', '应用重启，原任务结果待核实');
        work[slot] = null;
      }
      const control = { enabled: entry?.workState?.queueEnabled !== false, draining: false, pauseReason: entry?.workState?.queueEnabled === false ? 'user' : null, editing: false, editingId: null, editToken: null, wake: null, pendingAutoCompact: null };
      controllers.set(key, control);
      if (!profiles.has(id)) profiles.set(id, new Map());
      profiles.get(id).set(sid, control);
      if (control.enabled && entry && !entry.archivedAt && entry.workState?.queue?.length) waitForLifecycle(id, sid, control);
    }
    return controllers.get(key);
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
    const control = state(id, sid);
    return { generation, revision: versions.get(id)?.get(sid) || 0, sessionId: sid, enabled: control?.enabled === true, draining: Boolean(control?.draining || control?.steering), pauseReason: control?.pauseReason || null, workState: get(id, sid)?.workState || {} };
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
    await saveConversations();
    if (get(id, sid) === entry) emit(id, sid);
  }
  function editingNext(control, entry) {
    return control.editing && (!control.editingId || entry?.workState?.queue?.[0]?.id === control.editingId);
  }
  function waitForLifecycle(id, sid, control) {
    // This only waits for a local lock; it never queries or resends to a provider.
    if (control.wake) return;
    control.wake = setTimeout(() => {
      control.wake = null;
      if (controllers.get(keyFor(id, sid)) === control) void drain(id, sid);
    }, 250).unref();
  }
  // An open editor renews its lock. A page that was reloaded or crashed cannot, so its lock lapses.
  function leaseEdit(id, sid, control) {
    clearTimeout(control.editLease);
    control.editLease = setTimeout(() => {
      if (controllers.get(keyFor(id, sid)) === control && control.editing) finishEditing(id, sid, control.editToken);
    }, editLeaseMs).unref();
  }
  function renewEditing(id, sid, commandId = null, editToken = null) {
    const control = state(id, sid);
    // The lock is gone after a restart or a long sleep; the editor is still open, so take it again.
    if (!control.editing) pause(id, sid, 'editing', commandId, editToken);
    else if (control.editToken === editToken) leaseEdit(id, sid, control);
  }
  function pause(id, sid, reason = 'user', commandId = null, editToken = null) {
    const control = state(id, sid);
    const entry = get(id, sid);
    if (entry?.workState) delete entry.workState.queueRetryAt;
    if (reason === 'editing') {
      control.editingId = commandId; control.editToken = editToken;
      control.editing = true;
      leaseEdit(id, sid, control);
      if (control.pauseReason !== 'user') control.pauseReason = editingNext(control, entry) ? 'editing' : null;
    } else { control.enabled = false; control.pauseReason = 'user';
      if (entry) { entry.workState ||= {}; entry.workState.queueEnabled = false; }
    }
    emit(id, sid);
  }
  function pauseProfile(id) {
    for (const [sid, entry] of conversations.get(id) || []) {
      if (entry.archivedAt) continue;
      const control = profiles.get(id)?.get(sid);
      if (control?.enabled || control?.draining || control?.steering) pause(id, sid);
    }
  }
  function resume(id, sid) {
    const entry = get(id, sid);
    if (!entry || entry.archivedAt) throw new ApplicationError('会话已关闭或不存在，请重新选择会话', { code: 'session_unavailable' });
    const control = state(id, sid);
    if (entry.workState) delete entry.workState.queueRetryAt;
    control.enabled = true; control.pauseReason = null;
    entry.workState ||= {}; entry.workState.queueEnabled = true;
    emit(id, sid);
    void drain(id, sid);
    return snapshot(id, sid);
  }
  function finishEditing(id, sid, editToken = null) {
    const control = state(id, sid);
    if (control.editToken !== editToken) return snapshot(id, sid);
    clearTimeout(control.editLease);
    control.editing = false; control.editingId = null; control.editToken = null;
    if (control.pauseReason === 'editing') control.pauseReason = null;
    emit(id, sid);
    if (control.enabled) void drain(id, sid);
    return snapshot(id, sid);
  }
  function evaluateAutoCompaction(task) {
    if (task.kind !== 'prompt' || task.status !== 'succeeded' || task.result?.stopReason !== 'end_turn' || task.result.compacted === true) return false;
    const item = instances.get(task.profileId), entry = get(task.profileId, task.sessionId);
    const work = entry?.workState;
    if (!item || !entry || entry.archivedAt || !work?.autoCompact) return false;
    const control = state(task.profileId, task.sessionId);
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
    if (work.queueRunning?.kind === 'compact' || work.queue?.some(command => command.kind === 'compact' || command.text === '/compact')) {
      // A manual or automatic compression already owns this decision. Wait for
      // it to finish; that completed compression is then the previous action.
      control.pendingAutoCompact = { task, waitingFor: 'compaction' };
      return false;
    }
    work.queue = [{ id: randomUUID(), kind: 'compact', text: '压缩', autoCompact: true }, ...(work.queue || [])];
    return true;
  }
  function contextChanged(id, sid) {
    const control = controllers.get(keyFor(id, sid));
    if (!control?.pendingAutoCompact || control.pendingAutoCompact.waitingFor !== 'usage') return;
    const task = control.pendingAutoCompact.task;
    const inserted = evaluateAutoCompaction(task);
    if (!inserted) return;
    if (!control.draining) {
      void persist(id, sid).then(() => drain(id, sid)).catch(error => {
        publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败：${error.message}` });
      });
    }
  }
  function taskChanged(task) {
    if (task.status === 'running') return;
    let control = get(task.profileId, task.sessionId) ? state(task.profileId, task.sessionId) : null;
    if (task.kind === 'compact' && control?.pendingAutoCompact) {
      // Whether it succeeded or failed, the latest action was a compression
      // attempt. That is the other explicit rejection condition.
      control.lastEvaluatedAutoCompactTaskId = control.pendingAutoCompact.task.taskId;
      control.pendingAutoCompact = null;
    }
    const inserted = evaluateAutoCompaction(task);
    // Eligibility can create the first controller for an ordinary reply.
    control = controllers.get(keyFor(task.profileId, task.sessionId));
    if (inserted && !control.draining) {
      void persist(task.profileId, task.sessionId).then(() => drain(task.profileId, task.sessionId)).catch(error => {
        publish(task.profileId, 'queue-attention', { sessionId: task.sessionId, message: `队列保存失败：${error.message}` });
      });
      return;
    }
    // A CLI terminal result is not a user stop. Only the explicit stop action
    // records that intent; all other results hand off to the next pending item.
    if (!control?.enabled || control.draining || !get(task.profileId, task.sessionId)?.workState?.queue?.length) return;
    queueMicrotask(() => { void drain(task.profileId, task.sessionId); });
  }
  async function applyPending(item, sid, entry) {
    const pending = entry.workState?.pendingModelOptions;
    if (!pending) return;
    for (const [configId, value] of [['model', pending.model], [pending.effortId, pending.effort], ['speed', pending.speed]]) {
      if (configId && value) await modelService.change(item, sid, { configId, value });
    }
    // A newer choice may have arrived while the old one was applying.
    if (entry.workState.pendingModelOptions === pending) entry.workState.pendingModelOptions = null;
    await persist(item.id, sid);
  }
  async function execute(item, sid, entry, command, accepted) {
    const requestId = /^[a-zA-Z0-9-]{1,80}$/.test(command.id) ? command.id : undefined;
    if (command.kind === 'compact' || command.text === '/compact') {
      let result;
      try { result = await compactService.run(item, sid, { requestId }); }
      catch (error) {
        const packet = { sessionId: sid, update: { sessionUpdate: 'fox_compaction', status: 'failed', error: error.message || String(error) } };
        appendHistory(entry, packet); publish(item.id, 'acp-update', packet);
        accepted();
        return 'skipped';
      }
      if (result?.status === 'completed') { accepted(); return true; }
      if (result?.status === 'unconfirmed') { accepted(); return 'unconfirmed'; }
      if (result?.status === 'cancelled') { accepted(); return 'cancelled'; }
      // Never repeat a failed/uncertain compaction automatically.
      accepted();
      return 'skipped';
    }
    if (command.text === '/model') {
      accepted();
      publish(item.id, 'queue-attention', { sessionId: sid, message: '请在模型菜单中选择模型' });
      return 'skipped';
    }
    if (command.text.startsWith('/model ')) {
      accepted();
      await modelService.change(item, sid, { value: command.text.slice(7).trim(), requestId }); return true;
    }
    if (command.text === '/help') {
      accepted();
      const commands = cliCommands({ provider: item.provider, compact: Boolean(operation(item.id, 'compact', sid)), modes: entry.session?.modes?.availableModes || [] });
      const packets = [
        { sessionId: sid, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '/help' } } },
        { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `快捷命令\n${commands.map(command => `${command.name}  ${command.description}`).join('\n')}` } } },
      ];
      appendHistory(entry, ...packets);
      for (const packet of packets) publish(item.id, 'acp-update', packet);
      return true;
    }
    if (command.text === '/clear') {
      accepted();
      const control = state(item.id, sid);
      control.lifecycleIntent = true;
      try {
        await sessionService.create(item, {}, { clear: true, sessionId: sid });
      } finally { control.lifecycleIntent = false; }
      return false;
    }
    const mode = command.text.match(/^\/mode\s+(\S+)(?:\s+([\s\S]+))?$/);
    if (mode) await modeService.change(item, sid, { modeId: mode[1], requestId: mode[2] ? undefined : requestId });
    if (mode && !mode[2]) { accepted(); return true; }
    const result = await promptService.start(item, sid, { text: mode ? mode[2] : command.text, queued: true, queueCommandId: command.id, requestId, onAccepted: accepted }).promise;
    if (result?.stopReason === 'cancelled') return 'cancelled';
    return result?.stopReason === 'end_turn';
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
    const { command, entries, ids, pending } = nextBatch(entry.workState.queue, control);
    const canSend = () => control.enabled && get(id, sid) === entry && !entry.archivedAt &&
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
        response = await steer(item, { sessionId: sid, text: command.text }, canSend);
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
            if (controllers.get(keyFor(id, sid)) === control) void drain(id, sid);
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
      work.queueConsumed = [...(work.queueConsumed || []), ...ids].slice(-1000);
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
        if (get(id, sid) === entry) await persist(id, sid);
      } catch (error) {
        publish(id, 'queue-attention', { sessionId: sid, message: error.message });
      }
      control.steering = false;
      if (get(id, sid) === entry) {
        emit(id, sid);
        if (control.enabled && entry.workState.queue?.length) void drain(id, sid);
      }
    }
  }
  async function drain(id, sid) {
    const control = state(id, sid), item = instances.get(id), entry = get(id, sid);
    if (!control.enabled || control.steering) return;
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
      while (control.enabled && !control.steering && item && entry && !entry.archivedAt && !runner.busy(id, sid)) {
        if (lifecycle.isLocked(id, sid)) {
          waitForLifecycle(id, sid, control);
          break;
        }
        const first = entry.workState?.queue?.[0];
        if (!first) {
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
        const { command, entries, ids, pending } = nextBatch(entry.workState.queue, control);
        entry.workState.queue = pending;
        entry.workState.queueRunning = command;
        let consumed = false;
        const accepted = () => {
          if (consumed) return;
          consumed = true;
          entry.workState.queueConsumed = [...(entry.workState.queueConsumed || []), ...ids].slice(-1000);
        };
        try {
          try { await persist(id, sid); }
          catch (error) {
            unavailable = true;
            publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败，等待重试：${error.message}` });
            break; // No dispatch: finally restores this item without consuming it.
          }
          if (!control.enabled || lifecycle.isLocked(id, sid)) break;
          if (entry.disconnected) { await startAcp(item); await reconnectSession(id, entry); }
          await applyPending(item, sid, entry);
          if (!control.enabled || lifecycle.isLocked(id, sid)) break;
          const completed = await execute(item, sid, entry, command, accepted);
          accepted();
          const task = runner.get?.(id, sid, command.id);
          const status = task?.status || (typeof completed === 'string' ? completed : completed ? 'succeeded' : 'stopped');
          recordResult(entry.workState, command, status, task?.error, task);
        } catch (error) {
          if (get(id, sid) !== entry || (!consumed && lifecycle.isLocked(id, sid))) break;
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
      if (get(id, sid) === entry) {
        try { await persist(id, sid); } catch (error) {
          if (get(id, sid) === entry) publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败：${error.message}` });
        }
      }
      control.draining = false;
      if (get(id, sid) === entry) {
        emit(id, sid);
        // Keep the controller through persistence so a concurrent resume can reuse it.
        const next = entry.workState?.queue?.[0];
        const waitingForAttachment = control.pauseReason === 'attachment' && hasPendingAttachments(next?.text);
        if (item && control.enabled && next && !entry.archivedAt && !editingNext(control, entry) && !waitingForAttachment && !runner.busy(id, sid)) {
          if (unavailable || lifecycle.isLocked(id, sid)) waitForLifecycle(id, sid, control);
          else queueMicrotask(() => { void drain(id, sid); });
        }
      }
    }
  }
  function workChanged(id, sid) {
    if (!get(id, sid)) return;
    const control = state(id, sid);
    emit(id, sid);
    if (control.enabled) void drain(id, sid);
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
    state(profileId, sessionId);
    const work = get(profileId, sessionId).workState || {};
    const retained = work.queueResults?.find(result => result.id === taskId);
    const result = retained || (work.lastQueueResult?.id === taskId ? work.lastQueueResult : null);
    const running = [work.queueRunning, work.queueSteering].find(value => value?.id === taskId || value?.batchIds?.includes(taskId));
    const command = result || running || work.queue?.find(command => command.id === taskId);
    if (!command) return null;
    const kind = retained?.kind || commandKind(command);
    return { taskId, profileId, sessionId, kind, status: result?.status || (running ? 'running' : 'queued'), startedAt: result?.startedAt, finishedAt: result?.finishedAt, error: result?.error };
  }
  function list(id) {
    for (const [sid, entry] of conversations.get(id) || []) if (!entry.archivedAt) state(id, sid);
    return [...(profiles.get(id)?.keys() || [])].map(sid => { const { workState, ...runtime } = snapshot(id, sid); return { ...runtime, result: workState.lastQueueResult }; });
  }
  return { workChanged, saveControl: persist, resume, pause, pauseProfile, finishEditing, renewEditing, snapshot, taskChanged, contextChanged, busy, forget, list, getTask };
}
