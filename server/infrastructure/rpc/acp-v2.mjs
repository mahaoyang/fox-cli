import { pendingResultError } from './pending-result.mjs';

export function normalizeV2Options(options) {
  return options?.map(option => ({
    ...option,
    id: option.configId,
    options: option.options?.map(value => value.groupId ? { ...value, group: value.groupId } : value),
  }));
}

export function normalizeV2Initialize(result) {
  const { session, _meta } = result.capabilities || {};
  return { ...result, agentInfo: result.info, agentCapabilities: {
    _meta, loadSession: !!session,
    sessionCapabilities: { list: !!session, resume: !!session, close: !!session, delete: !!session?.delete,
      additionalDirectories: !!session?.additionalDirectories },
    promptCapabilities: { image: !!session?.prompt?.image, audio: !!session?.prompt?.audio,
      embeddedContext: !!session?.prompt?.embeddedContext },
  } };
}

const messageUpdates = new Set(['agent_message', 'agent_thought', 'user_message']);
const active = state => state === 'running' || state === 'requires_action';

export function createV2Lifecycle({ acquireBackground, onAutomaticTurn, dispatch }) {
  const states = new Map();
  function stateFor(id) {
    if (!states.has(id)) states.set(id, { state: 'idle', terminals: new Map(), toolCalls: new Map() });
    return states.get(id);
  }
  function settle(turn, outcome, error) {
    if (!turn || turn.done) return;
    turn.done = true;
    if (error) turn.reject(error);
    else turn.resolve(outcome);
  }
  function deferred() {
    const turn = {};
    turn.promise = new Promise((resolve, reject) => { turn.resolve = resolve; turn.reject = reject; });
    turn.promise.catch(() => {});
    return turn;
  }
  function prompt(sessionId, submit) {
    const session = stateFor(sessionId);
    if (session.prompt) throw new Error('原任务尚未结束，请等待回执或重新连接');
    const turn = session.prompt = deferred();
    Promise.resolve().then(submit).then(accepted => {
      if (typeof accepted?.messageId !== 'string') throw new Error('ACP v2 未返回消息 ID');
      turn.messageId = accepted.messageId;
      finishPrompt(session);
    }).catch(error => {
      if (session.prompt === turn) session.prompt = undefined;
      if (error.rpcCode === -32800) settle(turn, { stopReason: 'cancelled' });
      else settle(turn, undefined, error);
    });
    return turn.promise;
  }
  function finishPrompt(session) {
    const turn = session.prompt;
    const outcome = turn?.completed?.get(turn.messageId);
    if (!outcome) return;
    session.prompt = undefined;
    settle(turn, outcome);
  }
  function update(packet) {
    const { sessionId, update } = packet.params;
    const session = stateFor(sessionId);
    const kind = update.sessionUpdate;
    if (kind === 'state_update') {
      const previous = session.state;
      session.state = update.state;
      session.background = Array.isArray(update.background) ? update.background : undefined;
      // An omitted list leaves the liveness of previously reported work unknown.
      if (session.background?.length && !session.release) session.release = acquireBackground?.();
      if (session.background?.length === 0) {
        session.release?.(); session.release = undefined;
      }
      if (session.background) {
        const terminalIds = new Set(session.background.filter(item => item.type === 'terminal').map(item => item.terminalId));
        for (const [terminalId, terminal] of session.terminals) {
          if (terminal.background && !terminalIds.has(terminalId)) {
            terminal.background = false;
            reportTerminal(sessionId, terminalId, { sessionUpdate: 'tool_call_update' });
          }
        }
        for (const terminalId of terminalIds) {
          const terminal = session.terminals.get(terminalId) || {};
          if (terminal.exitStatus != null || terminal.background) continue;
          session.terminals.set(terminalId, terminal);
          terminal.background = true;
          reportTerminal(sessionId, terminalId, {
            sessionUpdate: terminal.visible ? 'tool_call_update' : 'tool_call',
            title: terminal.command || '后台终端', kind: 'execute', status: 'in_progress',
          });
          terminal.visible = true;
        }
      }
      if (active(update.state) && !session.parent && !session.prompt && !session.automatic) {
        const turn = session.automatic = deferred();
        onAutomaticTurn?.(sessionId, turn.promise, () => session.automatic === turn && active(session.state));
      }
      if (update.state === 'idle' && previous !== 'idle') {
        const outcome = { stopReason: update.stopReason || 'end_turn' };
        if (session.prompt) {
          const turn = session.prompt;
          turn.completed ||= new Map();
          for (const messageId of turn.messages || []) {
            if (!turn.completed.has(messageId)) turn.completed.set(messageId, outcome);
          }
          finishPrompt(session);
        }
        settle(session.automatic, outcome);
        session.automatic = undefined;
      }
      return;
    }
    if (kind === 'subagent_update' && typeof update.sessionId === 'string' && update.sessionId !== sessionId) {
      stateFor(update.sessionId).parent = sessionId;
    }
    if (kind === 'terminal_update') {
      const terminal = session.terminals.get(update.terminalId) || {};
      if ('command' in update) terminal.command = update.command;
      if ('exitStatus' in update) terminal.exitStatus = update.exitStatus;
      session.terminals.set(update.terminalId, terminal);
      if (terminal.visible && update.exitStatus != null) {
        reportTerminal(sessionId, update.terminalId, {
          sessionUpdate: 'tool_call_update', status: update.exitStatus.exitCode === 0 ? 'completed' : 'failed',
        });
        session.terminals.delete(update.terminalId);
      } else if (terminal.visible && typeof update.command === 'string') {
        reportTerminal(sessionId, update.terminalId, { sessionUpdate: 'tool_call_update', title: update.command });
      }
      return;
    }
    if ((kind === 'user_message' || kind === 'user_message_chunk') && session.prompt) {
      (session.prompt.messages ||= new Set()).add(update.messageId);
      finishPrompt(session);
      return; // Fox has already recorded the submitted user message.
    }
    if (kind === 'config_option_update') update.configOptions = normalizeV2Options(update.configOptions);
    if (messageUpdates.has(kind)) {
      const contents = update.content;
      if (!Array.isArray(contents)) return;
      for (const [index, content] of (contents.length ? contents : [{ type: 'text', text: '' }]).entries()) {
        dispatch({ ...packet, params: { sessionId, update: {
          ...update, sessionUpdate: kind + '_chunk', content, replace: index === 0,
        } } });
      }
      return;
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const known = session.toolCalls.has(update.toolCallId);
      const status = update.status ?? session.toolCalls.get(update.toolCallId);
      session.toolCalls.set(update.toolCallId, status);
      if (!known && kind === 'tool_call_update') {
        update.sessionUpdate = 'tool_call';
        update.title ||= '工具';
      }
    }
    if (kind === 'replay_complete') return;
    dispatch(packet);
  }
  const finalStatuses = new Set(['completed', 'failed', 'cancelled']);
  function close(error, outcome) {
    for (const [sessionId, session] of states) {
      for (const [terminalId, terminal] of session.terminals) {
        if (terminal.visible && terminal.exitStatus == null) {
          reportEnd(sessionId, 'acp-terminal:' + terminalId, outcome);
        }
      }
      for (const [toolCallId, status] of session.toolCalls) {
        if (!finalStatuses.has(status)) reportEnd(sessionId, toolCallId, outcome);
      }
      session.release?.();
      settle(session.prompt, undefined, pendingResultError('session/prompt', error));
      settle(session.automatic, undefined, error);
    }
    states.clear();
  }
  function reportTerminal(sessionId, terminalId, update) {
    dispatch({ method: 'session/update', params: { sessionId, update: {
      ...update, toolCallId: 'acp-terminal:' + terminalId, _meta: { fox: { backgroundLifecycle: true } },
    } } });
  }
  function reportEnd(sessionId, toolCallId, status) {
    dispatch({ method: 'session/update', params: { sessionId, update: {
      sessionUpdate: 'tool_call_update', toolCallId, status: status || 'failed',
      _meta: { fox: { backgroundLifecycle: true } },
    } } });
  }
  return { prompt, update, close,
    listBackgroundTasks(id) {
      return Array.from(states.get(id)?.terminals || []).filter(([, terminal]) => terminal.background && terminal.exitStatus == null)
        .map(([id, terminal]) => ({ toolCallId: 'acp-terminal:' + id, title: terminal.command || '后台终端', command: terminal.command, actions: [] }));
    },
    busy: () => [...states.values()].some(session => session.prompt || session.state !== 'idle' || session.release || session.background?.length),
    settleCancelledPrompt(id) {
      const turn = states.get(id)?.prompt;
      if (!turn || turn.done) return false;
      settle(turn, undefined, pendingResultError('session/prompt', new Error('提供商未确认停止')));
      return true;
    },
  };
}
