import { connectionStatus } from '../../core/connection-state.js';
import { $ } from '../../ui/dom.js';

// Connection state of the open conversation: title dot and the retry overlay.
export function createSessionStatus({ selected, renderAccountStatus }) {
  function updateSessionDot() {
    const item = selected(), dot = $('.live-dot');
    const active = item?.status === 'running' && !!item.sessionId;
    dot.dataset.state = active ? 'connected' : 'idle';
    dot.title = active ? '会话已连接' : '无活动会话';
  }
  function updateConnectionGate() {
    const item = selected();
    const failed = connectionStatus(item) === 'error';
    if (failed && $('.chat-panel').classList.contains('chat-fullscreen')) $('#chat-fullscreen').click();
    $('.session-layout').inert = !!failed;
    $('.session-surface').classList.toggle('is-disconnected', !!failed);
    $('.session-connect-overlay').classList.toggle('hidden', !failed);
    $('#start-button').textContent = '重试连接';
  }
  function setStatus() { updateConnectionGate(); updateSessionDot(); renderAccountStatus(); }
  return { updateSessionDot, updateConnectionGate, setStatus };
}
