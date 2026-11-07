import { appendHistory } from '../../domain/history.mjs';
import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../shared/contracts/errors.js';
import { extensions } from '../../../shared/policies/providers.js';
import { cliCommands } from '../../../shared/policies/commands.js';

// Queue execution has one owner on the server. No browser callback consumes entries.
export function createQueueService({ runner, instances, conversations, lifecycle, modelService, compactService, promptService, sessionService, rpc, operation, initializations, saveConversations, publish, reconnectSession, startAcp }) {
  const controllers = new Map(), versions = new Map(), profiles = new Map();
  const generation = randomUUID();
  let revision = 0;
  const rateLimited = error => /rate.?limit|too many requests|throttl|sending requests faster/i.test(String(error?.message || error || ''));
  const keyFor = (id, sid) => `${id}:${sid}`;
  const get = (id, sid) => conversations.get(id)?.get(sid);
  function state(id, sid) {
    const key = keyFor(id, sid);
    if (!controllers.has(key)) {
      const entry = get(id, sid);
      // A persisted reservation after a backend restart has no live owner.
      if (entry?.workState?.queueRunning) {
        const command = entry.workState.queueRunning;
        entry.workState.queue = [command, ...(entry.workState.queue || []).filter(value => value.id !== command.id)];
        entry.workState.queueRunning = null;
      }
      const control = { enabled: false, draining: false, pauseReason: null };
      controllers.set(key, control);
      if (!profiles.has(id)) profiles.set(id, new Map());
      profiles.get(id).set(sid, control);
    }
    return controllers.get(key);
  }
  function drop(id, sid) {
    controllers.delete(keyFor(id, sid));
    const profile = profiles.get(id);
    profile?.delete(sid);
    if (!profile?.size) profiles.delete(id);
  }
  function snapshot(id, sid) {
    const control = controllers.get(keyFor(id, sid));
    return { generation, revision: versions.get(id)?.get(sid) || 0, sessionId: sid, enabled: control?.enabled === true, draining: control?.draining === true, pauseReason: control?.pauseReason || null, workState: get(id, sid)?.workState || {} };
  }
  function emit(id, sid) {
    if (!versions.has(id)) versions.set(id, new Map());
    versions.get(id).set(sid, ++revision);
    publish(id, 'queue', snapshot(id, sid));
  }
  async function persist(id, sid) { const entry = get(id, sid); if (entry) { entry.workState ||= {}; entry.workState.revision = (entry.workState.revision || 0) + 1; } await saveConversations(); emit(id, sid); }
  function pause(id, sid, reason = 'user') {
    const control = state(id, sid);
    const entry = get(id, sid);
    if (entry?.workState) delete entry.workState.queueRetryAt;
    control.enabled = false;
    if (reason !== 'editing' || !control.pauseReason) control.pauseReason = reason;
    emit(id, sid);
  }
  function resumeInternal(id, sid) {
    const entry = get(id, sid);
    if (!entry || entry.archivedAt) throw new ApplicationError('会话已关闭或不存在，请重新选择会话', { code: 'session_unavailable' });
    if (lifecycle.isLocked(id, sid) && !runner.busy(id, sid)) {
      throw new ApplicationError('会话正在切换或管理操作中，请稍后点击“继续”恢复队列', { code: 'session_busy' });
    }
    const control = state(id, sid);
    const key = keyFor(id, sid);
    if (entry.workState) delete entry.workState.queueRetryAt;
    control.enabled = true; control.pauseReason = null;
    emit(id, sid);
    void drain(id, sid);
    return snapshot(id, sid);
  }
  function resume(id, sid) { return resumeInternal(id, sid); }
  function pauseForRateLimit(id, sid, control, entry, provider, error) {
    const cliName = provider === 'kiro' ? 'Kiro' : 'CLI';
    control.enabled = false;
    control.pauseReason = 'rate_limit';
    if (entry.workState) delete entry.workState.queueRetryAt;
    publish(id, 'queue-attention', { sessionId: sid, message: `${cliName} 请求受到限流，队列已暂停并保留当前项。请先在 CLI 中处理限流，准备好后点击“继续”。${error?.message ? ` ${error.message}` : ''}` });
  }
  function taskChanged(task) {
    if (task.status === 'running') return;
    const control = controllers.get(keyFor(task.profileId, task.sessionId));
    // Record an actual stop even when there was no queue at the time. Idle and
    // explicitly paused are distinct states; queue length cannot express intent.
    const compactEnded = task.kind === 'compact' && task.status !== 'cancelled';
    const interrupted = !compactEnded && (task.kind === 'prompt' || task.kind === 'compact') &&
      (task.status !== 'succeeded' || (task.kind === 'prompt' && task.result?.stopReason !== 'end_turn'));
    if (interrupted) {
      pause(task.profileId, task.sessionId, task.status === 'cancelled' || task.result?.stopReason === 'cancelled' ? 'user' : 'failure');
      return;
    }
    if (!control?.enabled || control.draining) return;
    queueMicrotask(() => { void drain(task.profileId, task.sessionId); });
  }
  async function applyPending(item, sid, entry) {
    const pending = entry.workState?.pendingModelOptions;
    if (!pending) return;
    for (const [configId, value] of [['model', pending.model], [pending.effortId, pending.effort]]) {
      if (configId && value) await modelService.change(item, sid, { configId, value });
    }
    // A newer choice may have arrived while the old one was applying.
    if (entry.workState.pendingModelOptions === pending) entry.workState.pendingModelOptions = null;
    await persist(item.id, sid);
  }
  async function execute(item, sid, entry, command, accepted) {
    if (command.kind === 'compact' || command.text === '/compact') {
      let result;
      try { result = await compactService.run(item, sid); }
      catch (error) {
        if (rateLimited(error) && !command.autoCompact) throw error;
        const packet = { sessionId: sid, update: { sessionUpdate: 'fox_compaction', status: 'failed', error: error.message || String(error) } };
        appendHistory(entry, packet); publish(item.id, 'acp-update', packet);
        accepted();
        return 'skipped';
      }
      if (result?.status === 'completed') { accepted(); return true; }
      if (result?.status === 'cancelled') { accepted(); return false; }
      const reason = result?.error || (result?.status === 'unconfirmed' ? '压缩结果未确认' : 'CLI 未能完成压缩');
      // Never repeat a failed/uncertain compaction automatically. Explicit
      // manual compaction throttles still pause and retain this item.
      if (rateLimited(reason) && !command.autoCompact) throw new Error(reason);
      accepted();
      return 'skipped';
    }
    if (command.text.startsWith('/model ')) {
      accepted();
      await modelService.change(item, sid, { value: command.text.slice(7).trim() }); return true;
    }
    if (command.text === '/help') {
      accepted();
      const commands = cliCommands({ provider: item.provider, compact: extensions(initializations.get(item.id)).includes(operation(item.id, 'compact')), modes: entry.session?.modes?.availableModes || [] });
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
        const created = await sessionService.create(item, {}, { clear: true, sessionId: sid });
        publish(item.id, 'session-created', { previousSessionId: sid, ...created });
      } finally { control.lifecycleIntent = false; }
      return false;
    }
    const mode = command.text.match(/^\/mode\s+(\S+)(?:\s+([\s\S]+))?$/);
    if (mode) await runner.start(item.id, sid, 'mode', () => rpc(item.id, 'session/set_mode', { sessionId: sid, modeId: mode[1] })).promise;
    if (mode && !mode[2]) { accepted(); return true; }
    const result = await promptService.start(item, sid, { text: mode ? mode[2] : command.text, queued: true, queueCommandId: command.id, onAccepted: accepted }).promise;
    return result?.stopReason === 'end_turn';
  }
  async function drain(id, sid) {
    const control = state(id, sid), item = instances.get(id), entry = get(id, sid);
    if (control.draining || !control.enabled || runner.busy(id, sid)) return;
    control.draining = true;
    try {
      while (control.enabled && item && entry && !entry.archivedAt && !runner.busy(id, sid)) {
        if (lifecycle.isLocked(id, sid)) { control.enabled = false; control.pauseReason = 'blocked'; break; }
        if (entry.disconnected) { await startAcp(item); await reconnectSession(id, entry); }
        await applyPending(item, sid, entry);
        if (!control.enabled) break;
        const command = entry.workState?.queue?.[0];
        if (!command) break;
        // A bare model command requires a visible chooser; retain it for explicit action.
        if (command.text === '/model') { control.enabled = false; control.pauseReason = 'model'; publish(id, 'queue-attention', { sessionId: sid, message: '请选择模型后继续队列' }); break; }
        // Reserve before awaiting anything: queue contains pending work only.
        entry.workState.queue = entry.workState.queue.filter(value => value.id !== command.id);
        entry.workState.queueRunning = command;
        let consumed = false;
        const accepted = () => {
          if (consumed) return;
          consumed = true;
          entry.workState.queueConsumed = [...(entry.workState.queueConsumed || []), command.id].slice(-1000);
        };
        try {
          await persist(id, sid);
          if (!control.enabled) break;
          const completed = await execute(item, sid, entry, command, accepted);
          if (completed) accepted();
          entry.workState.lastQueueResult = { ...command, status: completed === 'skipped' ? 'skipped' : completed ? 'succeeded' : 'stopped' };
          if (!completed) { control.enabled = false; control.pauseReason ||= 'user'; }
        } finally {
          entry.workState.queueRunning = null;
          // Rejected/unsent work returns ahead of pending work for manual recovery.
          if (!consumed) entry.workState.queue = [command, ...(entry.workState.queue || []).filter(value => value.id !== command.id)];
        }
      }
    } catch (error) {
      control.enabled = false; control.pauseReason = 'failure';
      if (rateLimited(error) && item && entry) {
        pauseForRateLimit(id, sid, control, entry, item.provider, error);
      } else {
        const message = error.code === 'session_busy'
          ? '会话正在切换或管理操作中，队列已暂停，请点击“继续”恢复'
          : `队列已暂停：${error.message}`;
        publish(id, 'queue-attention', { sessionId: sid, message });
      }
    } finally {
      if (!entry?.workState?.queue?.length) control.enabled = false;
      try { await persist(id, sid); } catch (error) {
        control.enabled = false; control.pauseReason = 'failure';
        emit(id, sid);
        publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败：${error.message}` });
      }
      control.draining = false;
      emit(id, sid);
      // Keep this controller through async persistence: a concurrent resume must
      // not be deleted by the previous drain's finalizer. Pauses survive empty queues.
      if (control.enabled && entry?.workState?.queue?.length) queueMicrotask(() => { void drain(id, sid); });
    }
  }
  function busy(id, sid) {
    const profile = profiles.get(id);
    if (sid) { const control = profile?.get(sid); return Boolean(control?.draining && !control.lifecycleIntent); }
    for (const control of profile?.values() || []) if (control.draining && !control.lifecycleIntent) return true;
    return false;
  }
  function forget(id, sid) {
    for (const [sessionId, control] of profiles.get(id) || []) if (!sid || sessionId === sid) { control.enabled = false; drop(id, sessionId); }
    if (sid) { versions.get(id)?.delete(sid); if (!versions.get(id)?.size) versions.delete(id); }
    else versions.delete(id);
  }
  function list(id) {
    return [...(profiles.get(id)?.keys() || [])].map(sid => { const { workState, ...runtime } = snapshot(id, sid); return runtime; });
  }
  return { resume, pause, snapshot, taskChanged, busy, forget, list };
}
