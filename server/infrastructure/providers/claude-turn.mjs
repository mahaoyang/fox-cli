import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';
import { claudeContext, claudeRequestUsage } from '../../../shared/policies/context-usage/adapters/claude.js';
import { contextPacket, count } from '../../../shared/policies/context-usage/common.js';
import { createOutputProgress, estimateOutputTokens } from '../../../shared/policies/output-progress.js';

function readContext(state, last, result, observedRequests) {
  const native = result?.modelUsage?.[last.model]?.contextWindow ?? result?.modelUsage?.[state.model]?.contextWindow;
  if (native) state.contextWindow = { model: last.model, size: native };
  const size = native ?? (state.contextWindow?.model === last.model ? state.contextWindow.size : undefined);
  const turn = claudeRequestUsage(result?.usage);
  const turnUsage = turn && { ...turn, ...(observedRequests && { observedRequests }) };
  return claudeContext(last, { size, selected: state.model, turnUsage });
}

// One turn on an open connection: translates Claude's stream into session updates and settles once.
export function createClaudeTurns({ active, connections, emit, redact, nativeBackground, scheduleIdleClose }) {
  const publishContext = (id, context, live) => emit(contextPacket(id, context, { live }));

  return function beginTurn(id, state, connection, { compact = false, automatic = false, content } = {}) {
    const { child, marker } = connection;
    clearTimeout(connection.idleTimer);
    // steers: IDs of mid-turn user messages Claude has not replayed (consumed) yet.
    const task = { child, cancelled: false, automatic, compact, steers: new Set() };
    active.set(id, task);
    const promise = new Promise((resolve, reject) => {
      let result, lastUsage, stdoutMessage, activeBlock, settled = false;
      let compacted = false, compactError;
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        if (active.get(id) === task) active.delete(id);
        if (connection.turn === task) {
          connection.turn = connection.waitingTurn;
          connection.waitingTurn = undefined;
          if (connection.turn && connections.get(id) === connection) active.set(id, connection.turn);
        }
        scheduleIdleClose(id, connection);
        fn(value);
      };
      task.settle = cause => done(cause ? reject : resolve, cause || (compact ? { compacted: false, stopReason: 'cancelled' } : { stopReason: 'cancelled' }));
      connection.turn = task;
      const streamed = new Map();
      const completed = new Set();
      const assistantEvents = new Set();
      // A streamed response and its assistant envelopes share a message ID.
      const modelMessages = new Set();
      const toolsSeen = new Set();
      const update = value => emit({ sessionId: id, update: value });
      const progress = createOutputProgress(tokens => update({ sessionUpdate: 'session_info_update',
        _meta: { fox: { kind: 'output_progress', tokens } } }));
      task.receive = event => {
        if (task.cancelled && event.type !== 'result') return;
        if ((event.type === 'stream_event' || event.type === 'assistant') ||
          (event.type === 'user' && task.inputId && event.uuid === task.inputId)) task.started = true;
        if (event.type === 'user' && event.isReplay) task.steers.delete(event.uuid);
        // A message sent too late for this turn starts its own turn: wait for that result.
        if (event.type === 'result' && task.steers.size && event.subtype === 'success' && !event.is_error && !task.cancelled) return;
        if (event.type === 'result') {
          result = event;
          if (nativeBackground) task.finish(0);
          else if (!child.stdin.writableEnded) child.stdin.end();
          return;
        }
        if (compact) {
          if (event.type === 'system' && event.subtype === 'compact_boundary') compacted = true;
          if (event.local_command_run?.command === 'compact' && event.local_command_outcome?.kind === 'failed') {
            compactError = event.message?.content?.find(block => block.type === 'text')?.text;
          }
          return;
        }
        // Automatic compaction drops earlier context; Fox sends its mounts again afterwards.
        if (event.type === 'system' && event.subtype === 'compact_boundary' && !event.parent_tool_use_id) {
          compacted = true;
          update({ sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'summarization_completed' } } });
          return;
        }
        if (event.type === 'stream_event') {
          const stream = event.event;
          if (stream?.type === 'message_start' && stream.message?.id) modelMessages.add(stream.message.id);
          if (event.parent_tool_use_id) return;
          if (stream?.type === 'message_start') { stdoutMessage = stream.message?.id; activeBlock = undefined; progress.start(); }
          if (stream?.type === 'content_block_delta') {
            const { estimated_tokens: estimate, text, thinking, partial_json: json } = stream.delta || {};
            progress.add(count(estimate) ?? estimateOutputTokens(text || thinking || json));
          }
          if (stream?.type === 'message_delta' && count(stream.usage?.output_tokens) != null) {
            progress.finish(stream.usage.output_tokens);
          }
          if (stream?.type === 'content_block_start') activeBlock = { index: stream.index, type: stream.content_block?.type };
          if (stream?.type === 'content_block_delta' && stdoutMessage) {
            const messageId = `${stdoutMessage}:${stream.index}`;
            const text = stream.delta?.text || stream.delta?.thinking;
            if (text && !completed.has(messageId)) {
              streamed.set(messageId, (streamed.get(messageId) || '') + text);
              update({
                sessionUpdate: stream.delta.type === 'thinking_delta' ? 'agent_thought_chunk' : 'agent_message_chunk',
                messageId, content: { type: 'text', text },
              });
            }
          }
        }
        if (event.type === 'assistant') {
          if (event.uuid && assistantEvents.has(event.uuid)) return;
          if (event.uuid) assistantEvents.add(event.uuid);
          const usage = event.message?.usage;
          if (!event.isSynthetic && event.message?.id && claudeRequestUsage(usage)) modelMessages.add(event.message.id);
          if (!event.parent_tool_use_id && !event.isSynthetic && count(usage?.input_tokens) != null && count(usage?.output_tokens) != null) {
            lastUsage = { usage, model: event.message.model };
            const context = readContext(state, lastUsage);
            if (context?.percentage != null) publishContext(id, context, true);
          }
          for (const [index, block] of (event.message?.content || []).entries()) {
            // Claude emits single-block assistant envelopes even when the
            // corresponding stream block is at a higher index.
            const streamIndex = event.message.content.length === 1 && event.message.id === stdoutMessage && activeBlock?.type === block.type
              ? activeBlock.index : index;
            const messageId = `${event.message.id || event.uuid || randomUUID()}:${streamIndex}`;
            if (!event.parent_tool_use_id && (block.type === 'text' || block.type === 'thinking')) {
              const snapshot = block.text || block.thinking || '';
              const previous = streamed.get(messageId) || '';
              const replace = !!previous && !snapshot.startsWith(previous) && !!snapshot;
              const text = replace ? snapshot : snapshot.slice(previous.length);
              if (completed.has(messageId)) continue;
              completed.add(messageId);
              streamed.delete(messageId);
              if (text) update({
                sessionUpdate: block.type === 'text' ? 'agent_message_chunk' : 'agent_thought_chunk',
                messageId, content: { type: 'text', text }, ...(replace ? { replace } : {}),
              });
              update({ sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'message_completed', messageId } } });
            }
            if (block.type === 'tool_use' && !toolsSeen.has(block.id)) {
              toolsSeen.add(block.id);
              update({ sessionUpdate: 'tool_call', toolCallId: block.id, title: block.name, status: 'in_progress', rawInput: block.input });
            }
          }
        }
        if (event.type === 'user' && Array.isArray(event.message?.content)) {
          for (const block of event.message.content.filter(part => part.type === 'tool_result')) {
            update({ sessionUpdate: 'tool_call_update', toolCallId: block.tool_use_id, status: block.is_error ? 'failed' : 'completed' });
          }
        }
      };
      task.finish = code => {
        if (settled) return;
        // Stored once per turn, including cancelled and failed ones.
        if (!compact && lastUsage) {
          const context = readContext(state, lastUsage, result, modelMessages.size);
          if (context?.percentage != null) publishContext(id, state.context = context);
        }
        if (result?.session_id === state.nativeId && !result.is_error) {
          // The native transcript is the fallback if the local marker cannot be written.
          try { writeFileSync(marker, '', { mode: 0o600, flag: 'wx' }); } catch {}
        }
        if (task.interrupted || (task.cancelled && !result)) return done(resolve, compact ? { compacted: false, stopReason: 'cancelled' } : { stopReason: 'cancelled' });
        if (connection.error || code !== 0 || result?.subtype !== 'success' || result.is_error) {
          const failure = new Error(redact(connection.error?.message || result?.errors?.join('\n') || result?.result || connection.stderr.trim() || `Claude Code 回复未完成 (${code})`));
          return done(reject, !result && task.submitted ? new UnconfirmedResultError(failure) : failure);
        }
        if (compact) {
          if (compactError || !compacted) {
            return done(resolve, { compacted: false, error: redact(compactError || 'Claude Code 未确认压缩完成') });
          }
          state.context = undefined;
          publishContext(id, null);
          return done(resolve, { compacted: true });
        }
        const outputTokens = count(result?.usage?.output_tokens) ?? count(lastUsage?.usage?.output_tokens);
        update({ sessionUpdate: 'session_info_update', _meta: { fox: { kind: 'turn_completion', status: 'completed', ...(outputTokens != null ? { outputTokens } : {}) } } });
        done(resolve, { stopReason: 'end_turn', ...(compacted && { compacted: true }) });
      };
      if (automatic) return;
      task.inputId = nativeBackground ? randomUUID() : undefined;
      const payload = JSON.stringify({ type: 'user', uuid: task.inputId, message: { role: 'user', content }, parent_tool_use_id: null }) + '\n';
      const written = cause => {
        if (cause) connection.error ||= cause;
        else task.submitted = true;
      };
      if (compact && !nativeBackground) child.stdin.end(payload, written);
      else child.stdin.write(payload, written);
    });
    task.promise = promise;
    return promise;
  };
}
