import { createResourceState } from '../../core/resource-state.js';
import { $ } from '../../ui/dom.js';

export function createWorkStatus({ state, activityFor, workKey, syncWork }) {
  function renderSaveStatus() {
    const el = $('#work-save-status');
    el.textContent = activityFor().saveError || (state.conversationWriteError ? `会话保存失败 · ${state.conversationWriteError}` : '');
    el.classList.toggle('hidden', !el.textContent);
  }
  function report(message, key) {
    activityFor(key).saveError = message;
    if (workKey() === key) renderSaveStatus();
  }
  const resources = createResourceState({
    instances: () => state.instances,
    report,
    settled: key => report('', key),
    reconciled: key => { if (workKey() === key) syncWork(); },
  });
  function reportConversationError(message) {
    state.conversationWriteError = message;
    renderSaveStatus();
  }
  return { resources, renderSaveStatus, reportConversationError };
}
