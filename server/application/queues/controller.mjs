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
  const keyFor = (id, sid) => `${id}:${sid}`;
  const get = (id, sid) => conversations.get(id)?.get(sid);
  function state(id, sid) {
    const key = keyFor(id, sid);
    if (!controllers.has(key)) {
      const control = { enabled: false, draining: false };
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
    return { generation, revision: versions.get(id)?.get(sid) || 0, sessionId: sid, enabled: control?.enabled === true, draining: control?.draining === true, workState: get(id, sid)?.workState || {} };
  }
  function emit(id, sid) {
    if (!versions.has(id)) versions.set(id, new Map());
    versions.get(id).set(sid, ++revision);
    publish(id, 'queue', snapshot(id, sid));
  }
  async function persist(id, sid) { const entry = get(id, sid); if (entry) { entry.workState ||= {}; entry.workState.revision = (entry.workState.revision || 0) + 1; } await saveConversations(); emit(id, sid); }
  function pause(id, sid) {
    const control = controllers.get(keyFor(id, sid));
    if (control) { control.enabled = false; if (!control.draining) drop(id, sid); }
    emit(id, sid);
  }
  function resume(id, sid) {
    const entry = get(id, sid);
    if (!entry || entry.archivedAt) throw new ApplicationError('会话已关闭或不存在，请重新选择会话', { code: 'session_unavailable' });
    if (lifecycle.isLocked(id, sid) && !runner.busy(id, sid)) {
      throw new ApplicationError('会话正在切换或管理操作中，请稍后点击“继续”恢复队列', { code: 'session_busy' });
    }
    state(id, sid).enabled = true;
    emit(id, sid);
    void drain(id, sid);
    return snapshot(id, sid);
  }
  function taskChanged(task) {
    if (task.status === 'running') return;
    const control = controllers.get(keyFor(task.profileId, task.sessionId));
    if (!control?.enabled || control.draining) return;
    // Completion is an explicit release; cancellation/failure never drains later work.
    // Compaction is the exception: once it ends (even failed/unconfirmed) queued prompts proceed.
    const compactEnded = task.kind === 'compact' && task.status !== 'cancelled';
    if (!compactEnded && (task.status !== 'succeeded' || (task.kind === 'prompt' && task.result?.stopReason !== 'end_turn'))) {
      pause(task.profileId, task.sessionId); return;
    }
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
      accepted();
      try {
        const result = await compactService.run(item, sid);
        return result.status !== 'cancelled';
      } catch (error) {
        // A failed compaction must release queued prompts just like a failed result.
        publish(item.id, 'queue-attention', { sessionId: sid, message: `压缩失败，继续队列：${error.message}` });
        return true;
      }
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
    const result = await promptService.start(item, sid, { text: mode ? mode[2] : command.text, queued: true, onAccepted: accepted }).promise;
    return result?.stopReason === 'end_turn';
  }
  async function drain(id, sid) {
    const control = state(id, sid), item = instances.get(id), entry = get(id, sid);
    if (control.draining || !control.enabled || runner.busy(id, sid)) return;
    control.draining = true;
    try {
      while (control.enabled && item && entry && !entry.archivedAt && !runner.busy(id, sid)) {
        if (lifecycle.isLocked(id, sid)) { control.enabled = false; break; }
        if (entry.disconnected) { await startAcp(item); await reconnectSession(id, entry); }
        await applyPending(item, sid, entry);
        const command = entry.workState?.queue?.[0];
        if (!command) break;
        // A bare model command requires a visible chooser; retain it for explicit action.
        if (command.text === '/model') { control.enabled = false; publish(id, 'queue-attention', { sessionId: sid, message: '请选择模型后继续队列' }); break; }
        let consumed = false;
        const accepted = () => {
          if (consumed) return;
          consumed = true;
          entry.workState.queue = entry.workState.queue.filter(value => value.id !== command.id);
          entry.workState.queueConsumed = [...(entry.workState.queueConsumed || []), command.id].slice(-1000);
          void persist(id, sid).catch(error => publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败：${error.message}` }));
        };
        const completed = await execute(item, sid, entry, command, accepted);
        if (completed) accepted();
        entry.workState.lastQueueResult = { ...command, status: completed ? 'succeeded' : 'stopped' };
        if (!completed) control.enabled = false;
      }
    } catch (error) {
      control.enabled = false;
      const message = error.code === 'session_busy'
        ? '会话正在切换或管理操作中，队列已暂停，请点击“继续”恢复'
        : `队列已暂停：${error.message}`;
      publish(id, 'queue-attention', { sessionId: sid, message });
    } finally {
      control.draining = false;
      if (!entry?.workState?.queue?.length) control.enabled = false;
      try { await persist(id, sid); } catch (error) {
        control.enabled = false;
        publish(id, 'queue-attention', { sessionId: sid, message: `队列保存失败：${error.message}` });
      }
      if (!control.enabled || !entry?.workState?.queue?.length) drop(id, sid);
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
