import { agentExecution, currentAgentSession } from '../../../shared/policies/agent-features.js';
import { composerWorkSettings } from '../../../shared/policies/settings.js';
import { $, toast } from '../../modules/ui.js';
// Per-session auto-compact, threshold and image-resize switches in the composer footer, plus the shared compaction clock.
export function createCompressionSettings({ state, selected, resources, composerDefaults }) {
  function compactElapsed() {
    if (!state.compactStartedAt) state.compactStartedAt = Date.now();
    const seconds = Math.floor((Date.now() - state.compactStartedAt) / 1000);
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  // One browser clock also covers queued compaction and switching conversations.
  setInterval(() => {
    const elapsed = $('#compact-elapsed');
    if (elapsed && state.compacting) elapsed.textContent = compactElapsed();
  }, 1000);
  let autoCompactEnabled = false;
  let compactThreshold = 80;
  $('#auto-compact').checked = autoCompactEnabled;
  $('#compact-threshold').value = compactThreshold;
  $('#compact-threshold-display').textContent = `${compactThreshold}%`;
  function compressionKey() { return selected()?.sessionId ? `${state.selected}:${selected().sessionId}` : null; }
  function syncCompressionSettings() {
    const key = compressionKey(), value = composerWorkSettings(selected(), resources.get(key));
    autoCompactEnabled = value.autoCompact === true;
    compactThreshold = value.threshold || 80;
    $('#auto-compact').checked = autoCompactEnabled;
    $('#auto-compact').disabled = !selected();
    $('#compact-threshold').disabled = !selected();
    $('#compact-threshold-display').disabled = !selected();
    const nativeCompaction = agentExecution(selected()?.provider, currentAgentSession(selected())).nativeCompaction;
    $('#auto-compact').closest('label').title = nativeCompaction
      ? 'CLI 自行管理原生压缩。开启此开关会按设定阈值额外触发 Fox 压缩。'
      : '上下文用量达到阈值时自动压缩对话';
    $('#auto-resize').checked = value.autoResize !== false;
    $('#auto-resize').disabled = !selected();
    $('#compact-threshold').value = compactThreshold;
    $('#compact-threshold-display').textContent = `${compactThreshold}%`;
  }
  async function changeComposerSetting(patch) {
    const key = compressionKey();
    if (key) resources.set(key, patch);
    try { await composerDefaults.remember(patch); } catch (error) { toast(error, { prefix: '默认值保存失败：', suffix: '' }); }
  }
  $('#auto-resize').onchange = () => void changeComposerSetting({ autoResize: $('#auto-resize').checked });
  $('#auto-compact').onchange = () => { autoCompactEnabled = $('#auto-compact').checked; void changeComposerSetting({ autoCompact: autoCompactEnabled }); };
  const thresholdInput = $('#compact-threshold');
  const thresholdDisplay = $('#compact-threshold-display');
  thresholdDisplay.onclick = () => {
    thresholdDisplay.classList.add('hidden'); thresholdInput.classList.remove('hidden');
    thresholdInput.value = compactThreshold; thresholdInput.dataset.original = String(compactThreshold); thresholdInput.focus(); thresholdInput.select();
  };
  thresholdInput.onblur = () => {
    compactThreshold = Math.min(100, Math.max(1, Number(thresholdInput.value) || compactThreshold));
    thresholdInput.value = compactThreshold; thresholdDisplay.textContent = `${compactThreshold}%`;
    thresholdInput.classList.add('hidden'); thresholdDisplay.classList.remove('hidden');
    if (compactThreshold !== Number(thresholdInput.dataset.original)) void changeComposerSetting({ threshold: compactThreshold });
  };
  thresholdInput.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation();
    if (event.key === 'Escape') thresholdInput.value = compactThreshold;
    thresholdInput.blur();
  };
  return { compactElapsed, syncCompressionSettings, compressionKey, autoCompact: () => autoCompactEnabled, threshold: () => compactThreshold };
}
