import { connectionStatus } from '../../core/connection-state.js';
import { $ } from '../../ui/dom.js';

// Connection state of the open conversation: the retry overlay.
export function createSessionStatus({ selected, renderAccountStatus }) {
  function updateConnectionGate() {
    const item = selected();
    const failed = connectionStatus(item) === 'error';
    if (failed && $('.chat-panel').classList.contains('chat-fullscreen')) $('#chat-fullscreen').click();
    // Leave session navigation and creation available when the selected session fails.
    $('.chat-transcript').inert = !!failed;
    $('.composer-wrap').inert = !!failed;
    $('.session-surface').classList.toggle('is-disconnected', !!failed);
    $('.session-connect-overlay').classList.toggle('hidden', !failed);
    $('#start-button').textContent = '重试连接';
  }
  function setStatus() { updateConnectionGate(); renderAccountStatus(); }
  return { updateConnectionGate, setStatus };
}
