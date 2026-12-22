import { backgroundDefaults } from '../../../shared/contracts/background-task.js';
import { open } from 'node:fs/promises';
import { createOutputProgress, estimateOutputTokens } from '../../../shared/policies/output-progress.js';
import { UnconfirmedResultError } from '../../../shared/contracts/errors.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { constants, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { contextPacket, count } from '../../../shared/policies/context-usage/common.js';
import { claudeContext, claudeRequestUsage } from '../../../shared/policies/context-usage/adapters/claude.js';
import { claudeCachedUsage, claudeControl, claudeStreamUsage, claudeUsage } from './claude-control.mjs';
import { readLines } from '../rpc/read-lines.mjs';

const claudeBackgroundGuidance = [
  backgroundDefaults,
  'For background jobs, use Bash with run_in_background: true.',
  'Keep the launcher attached. Report registration only with a native task ID, otherwise report failure.',
  'For background services check readiness with a timeout. Resume dependent work on completion.',
].join(' ');

// Effort starts at Haiku 5.5, Sonnet 4.6, and Opus 4.5.
function effortChoices(model) {
  const version = /^claude-(haiku|sonnet|opus)-(\d+)(?:-(\d+))?(?:-|$)/.exec(model);
  if (!version) return [];
  const [, tier, major, minor = '0'] = version;
  const [minMajor, minMinor] = { haiku: [5, 5], sonnet: [4, 6], opus: [4, 5] }[tier];
  return +major > minMajor || (+major === minMajor && +minor >= minMinor)
    ? ['auto', 'low', 'medium', 'high'] : [];
}

const nativeSessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const effortLabels = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };

export function claudeModelOptions(model, effort, advertised) {
  const choices = advertised ?? effortChoices(model);
  return choices.length ? [{
    id: 'reasoning_effort', category: 'thought_level', name: '思考深度', type: 'select',
    currentValue: choices.includes(effort) ? effort : 'auto',
    options: choices.map(value => ({ value, name: effortLabels[value] || value })),
  }] : [];
}

async function readTail(file, limit = 16384) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('后台任务输出不是普通文件');
    const buffer = Buffer.alloc(Math.min(info.size, limit));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, info.size - buffer.length);
    return buffer.toString('utf8', 0, bytesRead);
  } finally { await handle.close(); }
}

const backgroundMeta = { fox: { backgroundLifecycle: true } };

export function createClaudeAdapter({ spawn, resolve: resolveBinary, directory, configDirectory, emit, redact, defaultModel, controlCwd, log = () => {}, onUsage = () => {}, acquireBackground = () => () => {}, onAutomaticTurn = () => {}, usageCacheFile, openTaskLaunch, nativeBackground = Boolean(defaultModel) }) {
  const sessions = new Map();
  const active = new Map();
  const connections = new Map();
  const openingConnections = new Map();
  const controls = new AbortController();
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  function* projectFolders() {
    const projects = path.join(configDirectory, 'projects');
    for (const parent of [directory, configDirectory, projects]) {
      if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('Claude Code 会话目录路径已改变');
      }
    }
    if (!existsSync(projects)) return;
    for (const project of readdirSync(projects, { withFileTypes: true })) {
      if (project.isDirectory()) yield path.join(projects, project.name);
    }
  }

  function hasNativeTranscript(nativeId) {
    for (const folder of projectFolders()) {
      if (lstatSync(path.join(folder, `${nativeId}.jsonl`), { throwIfNoEntry: false })?.isFile()) return true;
    }
    return false;
  }

  function removeSessionFiles(nativeId) {
    if (!nativeSessionIdPattern.test(nativeId)) return false;
    const marker = path.join(directory, nativeId);
    let found = existsSync(marker);
    for (const folder of projectFolders()) {
      for (const name of [`${nativeId}.jsonl`, nativeId]) {
        const target = path.join(folder, name);
        if (!lstatSync(target, { throwIfNoEntry: false })) continue;
        rmSync(target, { recursive: name === nativeId, force: true });
        found = true;
      }
    }
    rmSync(marker, { force: true });
    return found;
  }

  function stop(id, signal = 'SIGTERM') {
    const task = active.get(id);
    if (!task) return;
    task.cancelled = true;
    task.child.kill(signal);
    const timer = setTimeout(() => task.child.kill('SIGKILL'), 3000);
    timer.unref();
    task.child.once('close', () => clearTimeout(timer));
  }
  function forceStop(id, error) {
    const task = active.get(id);
    if (!task) return false;
    task.cancelled = true;
    active.delete(id);
    const connection = connections.get(id);
    if (connection?.child === task.child) {
      clearTimeout(connection.idleTimer);
      connections.delete(id);
    }
    task.child.kill('SIGKILL');
    task.settle?.(error && task.submitted ? new UnconfirmedResultError(error) : error);
    return true;
  }

  const publishContext = (id, context, live) => emit(contextPacket(id, context, { live }));

  function readContext(state, last, result, observedRequests) {
    const native = result?.modelUsage?.[last.model]?.contextWindow ?? result?.modelUsage?.[state.model]?.contextWindow;
    if (native) state.contextWindow = { model: last.model, size: native };
    const size = native ?? (state.contextWindow?.model === last.model ? state.contextWindow.size : undefined);
    const turn = claudeRequestUsage(result?.usage);
    const turnUsage = turn && { ...turn, ...(observedRequests && { observedRequests }) };
    return claudeContext(last, { size, selected: state.model, turnUsage });
  }

  const controlArgs = ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--strict-mcp-config', '--setting-sources', ''];
  async function control(subtype) {
    const binary = await resolveBinary();
    if (closed) throw new Error('Claude Code 已断开');
    // Fox's traffic restriction makes Claude return only the built-in aliases.
    // Restore the host preference only for catalog discovery.
    const catalogEnv = subtype === 'initialize' ? {
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,
      DISABLE_ERROR_REPORTING: '1',
      DISABLE_TELEMETRY: '1',
      // Let Claude use cached feature flags for the full menu with telemetry off.
      CLAUDE_CODE_GB_DISK_CACHE_WHEN_TELEMETRY_OFF: '1',
    } : undefined;
    return claudeControl(spawn(binary, [...controlArgs, '--no-session-persistence'], controlCwd, catalogEnv), subtype, controls.signal);
  }

  function closeConnection(id) {
    openingConnections.delete(id);
    const connection = connections.get(id);
    if (!connection) return;
    connections.delete(id);
    connection.releaseTaskLaunch?.();
    clearTimeout(connection.idleTimer);
    connection.child.stdin.end();
    connection.child.kill();
  }

  function openConnection(id, state, resume, marker, launch) {
    const args = [
      ...controlArgs, '--include-partial-messages',
      ...(nativeBackground ? ['--replay-user-messages', '--append-system-prompt', claudeBackgroundGuidance] : []),
      ...(choicesFor(state.model).includes(state.effort) && state.effort !== 'auto' ? ['--effort', state.effort] : []),
      ...(state.model === 'default' ? [] : ['--model', state.model]),
      '--permission-mode', state.trusted ? 'bypassPermissions' : 'dontAsk',
      resume ? '--resume' : '--session-id', state.nativeId,
    ];
    let child;
    try { child = spawn(state.binary, args, state.cwd, launch?.env); }
    catch (error) { launch?.dispose(); throw error; }
    state.recoverNative = true;
    const connection = { child, background: new Map(), requests: new Map(), commands: new Map(), stderr: '', marker, releaseTaskLaunch: launch?.dispose };
    connections.set(id, connection);
    const update = value => emit({ sessionId: id, update: value });
    const fail = error => { connection.error ||= error; child.kill(); };
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stderr.on('data', chunk => { connection.stderr = (connection.stderr + chunk).slice(-4000); });
    child.once('close', code => {
      launch?.dispose();
      if (connections.get(id) === connection) connections.delete(id);
      clearTimeout(connection.idleTimer);
      for (const task of connection.background.values()) {
        update({ sessionUpdate: 'tool_call_update', toolCallId: task.id, status: 'failed', _meta: backgroundMeta });
      }
      connection.background.clear();
      for (const waiting of connection.requests.values()) waiting({ subtype: 'error', error: 'Claude Code 已断开' });
      connection.releaseBackground?.();
      const waitingTurn = connection.waitingTurn;
      connection.waitingTurn = undefined;
      connection.turn?.finish(code);
      waitingTurn?.finish(code);
    });
    readLines(child.stdout, line => {
      if (!line || connections.get(id) !== connection) return;
      try {
        const event = JSON.parse(line);
        if (event.type === 'rate_limit_event') {
          const usage = claudeStreamUsage(event.rate_limit_info);
          if (usage) onUsage(usage);
          return;
        }
        if (event.session_id && event.session_id !== state.nativeId) return;
        if (event.type === 'control_response') {
          const waiting = connection.requests.get(event.response?.request_id);
          if (waiting) { waiting(event.response); return; }
        }
        const turn = connection.turn;
        if (event.type === 'control_response' && turn?.interruptId && event.response?.request_id === turn.interruptId) {
          if (event.response.subtype === 'success') {
            turn.interrupted = true;
            const waiting = connection.waitingTurn;
            if (waiting && event.response.response?.cancelled?.includes(waiting.inputId)) {
              connection.waitingTurn = undefined;
              waiting.settle();
            }
          } else stop(id);
          return;
        }
        if (nativeBackground && event.type === 'system' && event.subtype === 'background_tasks_changed' && Array.isArray(event.tasks)) {
          for (const task of event.tasks) {
            if (typeof task?.task_id !== 'string' || !task.task_id || task.ambient) continue;
            const key = task.run_id || task.task_id;
            if (!findBackground(connection, task.task_id, task.run_id)) {
              registerBackground(connection, update, task.task_id, key, task.description, task.tool_use_id);
            }
          }
        }
        if (nativeBackground && event.type === 'system' && !event.ambient && typeof event.task_id === 'string') {
          const taskId = event.run_id || event.task_id;
          const current = findBackground(connection, event.task_id, event.run_id);
          if (current && event.subtype === 'task_started' && event.run_id && current.key !== taskId) {
            connection.background.delete(current.key);
            current.key = taskId;
            connection.background.set(taskId, current);
          }
          if ((event.subtype === 'task_started' || event.subtype === 'task_updated') && (event.is_backgrounded ?? event.patch?.is_backgrounded ?? ['local_agent', 'mcp_task', 'remote_agent'].includes(event.task_type)) && !current) {
            registerBackground(connection, update, event.task_id, taskId, event.description || event.patch?.description, event.tool_use_id);
          } else if (event.subtype === 'task_notification' && current) {
            connection.background.delete(current.key);
            connection.followUpExpected = true;
            update({
              sessionUpdate: 'tool_call_update', toolCallId: current.id, status: event.status === 'completed' ? 'completed' : event.status === 'stopped' ? 'cancelled' : 'failed',
              _meta: backgroundMeta,
              ...(event.summary ? { content: [{ type: 'content', content: { type: 'text', text: redact(event.summary) } }] } : {}),
            });
            scheduleIdleClose(id, connection);
          }
        }
        if (nativeBackground && event.type === 'assistant' && !event.parent_tool_use_id) {
          for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
            if (block.type !== 'tool_use' || block.name !== 'Bash' || typeof block.input?.command !== 'string') continue;
            connection.commands.set(block.id, block.input);
          }
        }
        if (nativeBackground && event.type === 'user' && !event.isReplay) {
          const result = event.tool_use_result;
          const backgroundId = result?.backgroundTaskId;
          for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
            if (block.type !== 'tool_result') continue;
            const input = connection.commands.get(block.tool_use_id);
            connection.commands.delete(block.tool_use_id);
            if (block.is_error || typeof backgroundId !== 'string') continue;
            const task = findBackground(connection, backgroundId)
              || registerBackground(connection, update, backgroundId, backgroundId);
            const file = result.backgroundOutputPath;
            if (typeof file === 'string' && path.isAbsolute(file) && path.basename(file) === backgroundId + '.output'
                && path.basename(path.dirname(file)) === 'tasks'
                && path.basename(path.dirname(path.dirname(file))) === state.nativeId) task.outputFile = file;
            if (input) {
              task.command = redact(input.command);
              if (typeof input.description === 'string' && input.description) task.title = redact(input.description);
            }
            update({ sessionUpdate: 'tool_call_update', toolCallId: task.id, title: task.title,
              rawInput: task.command, _meta: backgroundMeta });
          }
        }
        if (event.type === 'result') connection.commands.clear();
        if (nativeBackground) {
          const nativeFollowUp = ['task-notification', 'auto-continuation'].includes(event.origin?.kind)
            && (event.type === 'user' || event.type === 'result');
          if (nativeFollowUp && event.type === 'result' && event.num_turns === 0) return;
          const waitingForInput = connection.turn && !connection.turn.automatic && !connection.turn.started;
          const canStartFollowUp = !connection.turn || waitingForInput;
          const followUpOutput = connection.followUpExpected && !event.parent_tool_use_id
            && (event.type === 'assistant' || event.type === 'stream_event');
          if (canStartFollowUp && (nativeFollowUp || followUpOutput)) {
            // A native continuation can arrive just before Claude processes a
            // human message already written to stdin. Keep its result separate.
            connection.waitingTurn = connection.turn;
            connection.followUpExpected = false;
            const followUp = beginTurn(id, state, connection, { automatic: true });
            const task = connection.turn;
            connection.releaseBackground ||= acquireBackground();
            onAutomaticTurn(id, followUp, () => connection.turn === task);
            void followUp.catch(error => log({ source: 'claude', event: 'background-follow-up-failed', reason: error.message }));
          }
        }
        connection.turn?.receive(event);
      } catch (error) { fail(error); }
    }, fail);
    return connection;
  }

  function findBackground(connection, taskId, runId) {
    return connection.background.get(runId || taskId)
      || [...connection.background.values()].find(task => task.taskId === taskId && (!runId || task.key === task.taskId));
  }

  function registerBackground(connection, update, taskId, key, title = 'Claude 后台任务', toolUseId) {
    const input = connection.commands.get(toolUseId);
    const task = { id: 'claude-background:' + key, taskId, key, title: redact(title), command: input && redact(input.command) };
    connection.background.set(key, task);
    connection.releaseBackground ||= acquireBackground();
    clearTimeout(connection.idleTimer);
    update({ sessionUpdate: 'tool_call', toolCallId: task.id, title: task.title, status: 'in_progress', _meta: backgroundMeta });
    return task;
  }

  // Looking at or ending one background task, on the connection that owns it.
  async function backgroundTask(id, { toolCallId, action }) {
    const connection = connections.get(id);
    const task = [...connection?.background.values() || []].find(task => task.id === toolCallId);
    const rejected = message => Object.assign(new Error(message), { rpcRejected: true });
    if (!task) throw rejected('后台任务已结束');
    if (action === 'output') {
      if (!task.outputFile) return { output: null };
      try { return { output: redact(await readTail(task.outputFile)) }; }
      catch (error) {
        if (error.code === 'ENOENT') return { output: null };
        throw rejected('无法读取后台任务输出');
      }
    }
    if (action !== 'stop') throw rejected('不支持的后台任务操作');
    if (task.stopping) return task.stopping;
    task.stopping = stopBackgroundTask(id, connection, task, rejected).finally(() => { task.stopping = null; });
    return task.stopping;
  }

  async function stopBackgroundTask(id, connection, task, rejected) {
    const requestId = randomUUID();
    const response = await new Promise(resolve => {
      const finish = value => {
        clearTimeout(timer);
        connection.requests.delete(requestId);
        resolve(value);
      };
      const timer = setTimeout(() => finish({ subtype: 'error', error: '结束后台任务超时' }), 10000);
      connection.requests.set(requestId, finish);
      try {
        connection.child.stdin.write(JSON.stringify({ type: 'control_request', request_id: requestId,
          request: { subtype: 'stop_task', task_id: task.taskId } }) + '\n',
        error => { if (error) finish({ subtype: 'error', error: 'Claude Code 已断开' }); });
      } catch { finish({ subtype: 'error', error: 'Claude Code 已断开' }); }
    });
    if (response.subtype !== 'success') throw rejected(redact(response.error || '无法结束后台任务'));
    // A completion notification may already have closed the card.
    if (connection.background.delete(task.key)) {
      emit({ sessionId: id, update: { sessionUpdate: 'tool_call_update', toolCallId: task.id, status: 'cancelled', _meta: backgroundMeta } });
      scheduleIdleClose(id, connection);
    }
    return { stopped: true };
  }

  function scheduleIdleClose(id, connection) {
    clearTimeout(connection.idleTimer);
    if (connection.turn || connection.background.size || connections.get(id) !== connection) return;
    connection.idleTimer = setTimeout(() => closeConnection(id), 30000);
    connection.idleTimer.unref();
  }

  function beginTurn(id, state, connection, { compact = false, automatic = false, content } = {}) {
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
  }

  async function prompt(id, state, blocks, compact = false) {
    while (active.get(id)?.automatic) {
      const followUp = await active.get(id).promise.catch(() => null);
      if (followUp?.stopReason === 'cancelled') return { stopReason: 'cancelled' };
    }
    if (closed || sessions.get(id) !== state) throw new Error('Claude Code 会话未连接');
    if (active.has(id)) throw Object.assign(new Error('Claude Code 会话已有运行任务'), { rpcRejected: true });
    const marker = path.join(directory, state.nativeId);
    const resume = lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
      (state.recoverNative && hasNativeTranscript(state.nativeId));
    if (compact && !resume) return { compacted: false, error: '当前 Claude Code 会话还没有可压缩的消息' };
    let connection = connections.get(id);
    if (!connection && openTaskLaunch) {
      if (openingConnections.has(id)) throw Object.assign(new Error('Claude Code 会话已有运行任务'), { rpcRejected: true });
      const opening = {};
      openingConnections.set(id, opening);
      let launch;
      try { launch = await openTaskLaunch(id); }
      catch (error) { log({ source: 'claude', event: 'background-launch-unavailable', reason: error.code || error.name }); }
      if (openingConnections.get(id) !== opening || closed || sessions.get(id) !== state) {
        launch?.dispose();
        return { stopReason: 'cancelled' };
      }
      openingConnections.delete(id);
      connection = openConnection(id, state, resume, marker, launch);
    }
    connection ||= openConnection(id, state, resume, marker);
    return beginTurn(id, state, connection, { compact, content: promptContent(blocks) });
  }

  const promptContent = blocks => blocks.map(block => block.type === 'image'
    ? { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } }
    : { type: 'text', text: block.type === 'resource' ? block.resource.text : block.text });

  // Claude Code reads user messages from stdin while a turn runs: it folds them into the
  // running turn at the next tool boundary, or answers them as the next turn.
  function steer(id, params) {
    const task = active.get(id), connection = connections.get(id);
    if (!nativeBackground || !task || !connection || connection.turn !== task || !task.submitted ||
        task.automatic || task.compact || task.cancelled || task.interruptId) {
      return { queued: false, retryable: !task || (!task.submitted && !task.automatic && !task.interruptId), dropped: '当前没有可插话的运行任务' };
    }
    const uuid = randomUUID();
    task.steers.add(uuid);
    const payload = JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: promptContent(params.prompt) }, parent_tool_use_id: null }) + '\n';
    return new Promise((resolve, reject) => connection.child.stdin.write(payload, cause => {
      if (cause) {
        task.steers.delete(uuid);
        connection.error ||= cause;
        return reject(cause);
      }
      emit({ sessionId: id, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: String(params.message || '') } } });
      resolve({ queued: true });
    }));
  }

  const adapter = new EventEmitter();
  let closed = false;
  adapter.kill = () => {
    if (closed) return;
    closed = true;
    controls.abort();
    for (const id of [...active.keys()]) forceStop(id, new Error('Claude Code 已断开'));
    for (const id of connections.keys()) closeConnection(id);
    sessions.clear();
    adapter.emit('exit');
  };
  adapter.settleCancelledPrompt = sessionId => forceStop(sessionId, new Error('提供商未确认停止'));
  let models = [
    { value: 'default', name: 'Claude Code 默认模型' },
    { value: 'sonnet', name: 'Claude Sonnet' },
    { value: 'opus', name: 'Claude Opus' },
    { value: 'haiku', name: 'Claude Haiku' },
  ];
  let catalog, nextCatalogCheck = 0;
  function modelName(model) {
    const label = model.displayName || model.value;
    if (typeof model.resolvedModel !== 'string' || !model.resolvedModel) return label;
    const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?:-|$))?/i.exec(model.resolvedModel) || [];
    const version = major && [major, minor].filter(Boolean).join('.');
    const resolved = family ? `${family[0].toUpperCase()}${family.slice(1)} ${version}` : model.resolvedModel;
    if (model.value === 'default') return `Claude Code 默认 · ${resolved}`;
    if (version && !/\d+(?:[.-]\d+)?/.test(label)) return resolved;
    return label;
  }
  function discoverModels() {
    if (Date.now() < nextCatalogCheck) return;
    catalog ||= control('initialize').then(data => {
      if (!Array.isArray(data?.models)) throw new Error('Claude Code 未提供模型列表');
      const choices = data.models.filter(model => typeof model?.value === 'string' && model.value).map(model => ({
        value: model.value,
        name: modelName(model),
        resolvedModel: model.resolvedModel,
        overflow: model.overflow === true,
        isDefault: model.value === 'default',
        efforts: model.supportsEffort
          ? ['auto', ...(Array.isArray(model.supportedEffortLevels) ? model.supportedEffortLevels : []).filter(value => value !== 'auto' && Object.hasOwn(effortLabels, value))]
          : [],
      }));
      if (!choices.length) throw new Error('Claude Code 未提供模型列表');
      models = choices;
    }).catch(() => {
      // Keep the last usable list if Claude Code is temporarily unavailable.
    }).finally(() => {
      catalog = undefined;
      nextCatalogCheck = Date.now() + 60000;
    });
    return catalog;
  }
  function choicesFor(model) {
    return defaultModel ? models.find(option => option.value === model)?.efforts ?? [] : effortChoices(model);
  }
  function configOptions(model, effort) {
    const options = claudeModelOptions(model, effort, choicesFor(model));
    if (defaultModel) options.unshift({ id: 'model', name: '模型', type: 'select', currentValue: model, options: models });
    return options;
  }
  let usageRequest;
  // The CLI's own query often returns no windows. Retrying right away only adds
  // requests, so fall back to the snapshot it saved on its last success.
  async function readUsage() {
    const cached = usageCacheFile && claudeCachedUsage(usageCacheFile);
    if (cached && Date.now() - cached.fetchedAt < 5 * 60000) return cached;
    let reason;
    try {
      const response = await control('get_usage');
      const data = claudeUsage(response);
      if (data) return data;
      reason = response?.rate_limits_available !== true ? '订阅额度不可用' : '额度字段为空';
    } catch (error) { reason = error.message; }
    log({ source: 'claude', event: 'usage-unavailable', reason, cached: !!cached });
    return cached || { reason };
  }
  adapter.call = async (method, params = {}) => {
    if (closed) throw new Error('Claude Code 已断开');
    const { sessionId, nativeSessionId, cwd } = params;
    if (defaultModel && method === 'account/usage') {
      usageRequest ||= readUsage().finally(() => { usageRequest = undefined; });
      const data = await usageRequest;
      return data.reason ? { success: false, message: `Claude Code 本次未返回订阅额度（${data.reason}）` } : { success: true, data };
    }
    if (defaultModel && ['fox/modelOptions', 'session/new', 'session/load'].includes(method)) {
      await discoverModels();
      if (closed) throw new Error('Claude Code 已断开');
    }
    const savedModel = method === 'session/load' && typeof params.model === 'string' && params.model;
    const model = defaultModel
      ? savedModel || [params.model, defaultModel(), 'default'].find(value => models.some(option => option.value === value)) || models[0].value
      : params.model;
    if (defaultModel && method === 'initialize') return {
      protocolVersion: 1, agentInfo: { name: 'Claude Code', protocol: 'Stream JSON' },
      agentCapabilities: {
        loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { close: {}, delete: {} },
        _meta: { fox: { extensionMethods: ['session/context', 'session/compact', 'account/usage', ...(nativeBackground ? ['_session/steer'] : [])] } },
      },
    };
    if (defaultModel && method === 'fox/modelOptions') return { configOptions: configOptions(model, params.reasoningEffort) };
    if (method === 'session/new' || method === 'session/load') {
      if (method === 'session/load' && !nativeSessionId && !params.allowEmpty) throw new Error(defaultModel ? '此会话缺少 Claude Code 原生会话 ID，请迁移到新会话继续' : '旧 CCR 直连会话请通过新会话继续');
      const nativeId = nativeSessionId || randomUUID();
      if (!nativeSessionIdPattern.test(nativeId)) throw new Error('Claude Code 会话 ID 无效');
      const id = sessionId || nativeId;
      const binary = await resolveBinary();
      if (closed) throw new Error('Claude Code 已断开');
      if (active.has(id) || connections.get(id)?.background.size) {
        const existing = sessions.get(id);
        if (existing?.nativeId === nativeId) return { sessionId: id, nativeSessionId: nativeId, cwd: existing.cwd, configOptions: configOptions(existing.model, existing.effort) };
        throw new Error('Claude Code 会话已有运行任务');
      }
      closeConnection(id);
      sessions.set(id, { binary, nativeId, cwd, model, recoverNative: method === 'session/load', effort: params.reasoningEffort, trusted: params._meta?.kiro?.policyPreset?.includes('allow-all') === true });
      return { sessionId: id, nativeSessionId: nativeId, cwd, configOptions: configOptions(model, params.reasoningEffort) };
    }
    const state = sessions.get(sessionId);
    if (method === 'session/delete') {
      if (active.has(sessionId)) throw new Error('会话正在执行');
      closeConnection(sessionId);
      const found = removeSessionFiles(nativeSessionId || state?.nativeId);
      sessions.delete(sessionId);
      return { found };
    }
    if (method === 'session/close') { stop(sessionId); closeConnection(sessionId); sessions.delete(sessionId); return {}; }
    if (method === 'session/cancel') {
      openingConnections.delete(sessionId);
      const task = active.get(sessionId);
      if (nativeBackground && task && !task.interruptId) {
        task.interruptId = randomUUID();
        const cancelQueued = task.steers.size > 0 || connections.get(sessionId)?.waitingTurn;
        task.steers.clear();
        task.child.stdin.write(JSON.stringify({
          type: 'control_request', request_id: task.interruptId,
          request: { subtype: 'interrupt', ...(cancelQueued ? { cancel_queued: true } : {}) },
        }) + '\n', error => { if (error && active.get(sessionId) === task) stop(sessionId); });
      } else stop(sessionId);
      return {};
    }
    if (!state) throw new Error('Claude Code 会话未连接');
    if (method === 'session/context') {
      // Nothing known yet (e.g. after a restart) must not clear the saved figure.
      if (state.context) publishContext(sessionId, state.context);
      return { context: state.context };
    }
    if (method === 'session/set_config_option') {
      if (active.has(sessionId) || connections.get(sessionId)?.background.size) {
        throw Object.assign(new Error('请等待 Claude Code 任务结束后切换模型设置'), { rpcRejected: true });
      }

      if (params.configId === 'model') {
        if (defaultModel && !models.some(option => option.value === params.value)) throw Object.assign(new Error('模型不在当前可用列表中'), { rpcRejected: true });
        if (state.model !== params.value) {
          state.effort = 'auto';
          state.context = undefined;
          publishContext(sessionId, null);
        }
        state.model = params.value;
      }
      else if (params.configId === 'reasoning_effort' && choicesFor(state.model).includes(params.value)) state.effort = params.value;
      else throw Object.assign(new Error('此 Claude 模型不支持该思考档位'), { rpcRejected: true });
      closeConnection(sessionId);
      return { configOptions: configOptions(state.model, state.effort) };
    }
    if (method === '_session/steer') return steer(sessionId, params);
    if (method === 'session/prompt') return prompt(sessionId, state, params.prompt);
    if (method === 'session/compact') return prompt(sessionId, state, [{ type: 'text', text: '/compact' }], true);
    throw new Error(`Claude Code 不支持操作 ${method}`);
  };
  if (nativeBackground) {
    adapter.listBackgroundTasks = id => Array.from(connections.get(id)?.background.values() || [], task => ({
      toolCallId: task.id, title: task.title, command: task.command,
      actions: task.outputFile ? ['output', 'stop'] : ['stop'],
    }));
    adapter.backgroundTask = backgroundTask;
  }
  return adapter;
}
