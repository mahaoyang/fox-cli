import appInfo from '../../../shared/app-info.cjs';

// One monotonic timeline per active session. No packet contents or command arguments.
const progress = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan']);

export function createTurnTiming(log, now = () => performance.now()) {
  const active = new Map();
  function start(profileId, sessionId, provider) {
    const key = JSON.stringify([profileId, sessionId]);
    const started = now();
    let last = started, tick = started, stage = 'prepare', warned = false;
    function report(event, time, duration) {
      log({ source: 'prompt', profileId, sessionId, event, stage,
        durationMs: Math.round(duration), elapsedMs: Math.round(time - started) });
    }
    function checkLoop(time) {
      if (time - tick >= 750) report('loop-delay', time, time - tick - 250);
      tick = time;
    }
    function check(time) {
      checkLoop(time);
      if (!warned && time - last >= 15000) {
        report('stage-wait', time, time - last);
        warned = true;
      }
    }
    const timer = setInterval(() => check(now()), 250);
    timer.unref();
    function mark(next) {
      const time = now();
      if (time - last >= (stage === 'prepare' ? 250 : 15000)) report('stage-end', time, time - last);
      stage = next;
      last = time;
      warned = false;
    }
    const tools = new Set(), messages = new Set();
    let anonymousTools = 0, anonymousMessages = 0, textOpen = false, replyLength = 0;
    function receive(kind, update) {
      if (stage === 'prepare') return;
      const tool = kind === 'tool_call' || kind === 'tool_call_update';
      if (tool) {
        if (update.toolCallId) tools.add(update.toolCallId);
        else if (kind === 'tool_call') anonymousTools++;
        textOpen = false;
      } else if (kind === 'agent_message_chunk') {
        if (update.messageId) messages.add(update.messageId);
        else if (!textOpen) anonymousMessages++;
        textOpen = true;
        if (typeof update.content?.text === 'string') replyLength += update.content.text.length;
      }
      mark(kind === 'tool_call' ? 'tool' : kind === 'tool_call_update' ? 'after-tool-update' : 'stream');
    }
    active.set(key, receive);
    return {
      sent: () => mark('first-update'),
      finish(outcome) {
        clearInterval(timer);
        if (active.get(key) === receive) active.delete(key);
        checkLoop(now());
        mark('done');
        log({ source: 'prompt', event: 'turn-summary', version: appInfo.version, provider, profileId, sessionId,
          outcome, elapsedMs: Math.round(last - started), toolCalls: tools.size + anonymousTools,
          replyMessages: messages.size + anonymousMessages, replyLength });
      },
    };
  }
  function received(id, sid, kind, update = {}) {
    if (!progress.has(kind)) return;
    active.get(JSON.stringify([id, sid]))?.(kind, update);
  }
  return { start, received };
}
