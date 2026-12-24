import { createTokenTicker } from './token-ticker.js';
import { commandText, createCommandHold } from './command-hold.js';
import { currentTurnTokens } from './output-tokens.js';

function formatElapsed(ms) {
  const sec = Math.max(1, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60), rem = sec % 60;
  return `${min}m ${rem}s`;
}

// Own the live row and its timers. Only the transcript renderer attaches the row.
export function createReplyActivity({ box, aiMarker, esc, compactElapsed, scheduleMessageRender }) {
  const ticker = createTokenTicker();
  const commandHold = createCommandHold(scheduleMessageRender);
  let liveStartedAt = 0, liveOwner, timer;

  function reset() {
    clearInterval(timer);
    timer = undefined;
    liveStartedAt = 0;
    liveOwner = undefined;
    commandHold.reset();
    ticker.reset();
  }

  function tick() {
    const tokens = box.querySelector('#live-tokens');
    const text = ticker.tick();
    if (tokens && tokens.textContent !== text) tokens.textContent = text;
    const elapsed = box.querySelector('#live-elapsed');
    const label = elapsedLabel();
    if (elapsed && elapsed.textContent !== label) elapsed.textContent = label;
  }

  function elapsedLabel() {
    const ms = Date.now() - liveStartedAt;
    return ms >= 2000 ? ` · ${formatElapsed(ms)}` : '';
  }

  return function render({ messages, busy, owner, turn, compacting }) {
    if (!busy || !messages.length || compacting || owner !== liveOwner) reset();
    if (!busy || !messages.length) return '';
    if (!compacting && !timer) {
      liveOwner = owner;
      liveStartedAt = Date.now();
      timer = setInterval(tick, 100);
    }
    const last = messages.at(-1);
    const command = compacting ? null : commandHold.pick(last, turn);
    const receiving = !command && !compacting && !last.final && ['assistant', 'thought'].includes(last.role);
    const runningTool = command === last && ['pending', 'in_progress'].includes(last.status);
    const receivingText = receiving ? (last.text || '').trimEnd() : '';
    const latestLine = receivingText.slice(receivingText.lastIndexOf('\n') + 1).trim();
    // Only the visible suffix needs Unicode iteration, even for a very long line.
    const tail = Array.from(latestLine.slice(-362));
    const toolLabel = command ? commandText(command).replace(/\s+/g, ' ').trim() : '';
    const toolSummary = toolLabel.length > 80 ? `${toolLabel.slice(0, 79)}…` : toolLabel;
    const status = compacting ? 'compacting' : receiving ? 'receiving' : runningTool ? 'tool' : 'waiting';
    const label = status === 'compacting'
      ? '正在压缩上下文'
      : status === 'receiving'
        ? (last.role === 'thought' ? '思考中' : '正在回复')
        : status === 'tool' ? '正在执行' : '等待响应';
    const detail = status === 'compacting'
      ? `<span id="compact-elapsed">${compactElapsed()}</span>`
      : command
        ? esc(toolSummary)
        : status === 'receiving'
          ? esc(tail.length > 180 ? '…' + tail.slice(-180).join('') : latestLine)
          : '';
    const elapsedBadge = status === 'compacting' ? '' : `<span id="live-elapsed">${elapsedLabel()}</span>`;
    if (!compacting) ticker.aim(currentTurnTokens(messages, turn), turn);
    const tokensBadge = `<span id="live-tokens">${ticker.text()}</span>`;
    return `<div class="message assistant receiving-preview" data-live-status="${status}" role="status" aria-live="off" aria-label="${label}">${aiMarker('activity')}<div class="reply-activity"><span class="reply-activity-label">${label}${elapsedBadge}${tokensBadge}</span><span class="receiving-text" dir="auto"><span class="reply-tail">${detail}</span></span></div></div>`;
  };
}
