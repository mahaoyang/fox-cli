import { isCompaction } from '../../domain/queue.mjs';
import { appendHistory } from '../../domain/history.mjs';
import { cliCommands } from '../../../shared/policies/commands.js';

export function createQueueExecutor({
  modelService, compactService, promptService, sessionService, modeService, operation, publish, persist,
}) {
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
  async function execute(item, sid, entry, command, accepted, control) {
    const requestId = /^[a-zA-Z0-9-]{1,80}$/.test(command.id) ? command.id : undefined;
    if (isCompaction(command)) {
      let result;
      try { result = await compactService.run(item, sid, { requestId }); }
      catch (error) {
        const packet = { sessionId: sid, update: { sessionUpdate: 'fox_compaction', status: 'failed', error: error.message || String(error) } };
        appendHistory(entry, packet); publish(item.id, 'acp-update', packet);
        accepted();
        return 'skipped';
      }
      // Never repeat a failed/uncertain compaction automatically.
      accepted();
      if (result?.status === 'completed') return true;
      if (result?.status === 'unconfirmed' || result?.status === 'cancelled') return result.status;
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
  return { applyPending, execute };
}
