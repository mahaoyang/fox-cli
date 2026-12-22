import { agentExecution, currentAgentSession } from '../../../shared/policies/agent-features.js';
import { composerWorkSettings } from '../../../shared/policies/settings.js';
import { $, toast } from '../../ui/dom.js';
// Per-session auto-compact and CLI-wide threshold controls in the composer footer, plus the shared compaction clock.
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
  const thresholdInput = $('#compact-threshold');
  const thresholdDisplay = $('#compact-threshold-display');
  function syncThresholdVisual() {
    const nativeCompaction = agentExecution(selected()?.provider, currentAgentSession(selected())).nativeCompaction;
    thresholdDisplay.textContent = `${compactThreshold}%`;
    thresholdDisplay.setAttribute('aria-pressed', String(autoCompactEnabled));
    thresholdDisplay.classList.toggle('is-active', autoCompactEnabled);
    // The ring marks where automatic compaction starts.
    $('#context-usage').classList.toggle('has-limit', autoCompactEnabled);
    $('#context-usage').style.setProperty('--limit', compactThreshold);
    thresholdDisplay.title = [
      autoCompactEnabled ? `自动压缩：用到 ${compactThreshold}% 时` : '自动压缩：关',
      nativeCompaction && 'CLI 自带压缩，这里是额外触发',
      `单击改阈值 · 双击${autoCompactEnabled ? '关闭' : '开启'} · 此 CLI 的会话通用`,
    ].filter(Boolean).join('\n');
  }
  thresholdInput.value = compactThreshold;
  syncThresholdVisual();
  function compressionKey() { return selected()?.sessionId ? `${state.selected}:${selected().sessionId}` : null; }
  function syncCompressionSettings() {
    const key = compressionKey(), value = composerWorkSettings(selected(), resources.get(key));
    autoCompactEnabled = value.autoCompact === true;
    compactThreshold = value.threshold || 80;
    thresholdInput.disabled = !selected();
    thresholdDisplay.disabled = !selected();
    if (document.activeElement !== thresholdInput) thresholdInput.value = compactThreshold;
    syncThresholdVisual();
  }
  async function changeComposerSetting(patch) {
    const key = compressionKey();
    if (key) resources.set(key, patch);
    try { await composerDefaults.remember(patch); } catch (error) { toast(error, { prefix: '默认值保存失败：', suffix: '' }); }
  }
  let clickTimer = 0;
  function cancelPendingClick() {
    if (!clickTimer) return;
    clearTimeout(clickTimer);
    clickTimer = 0;
  }
  document.addEventListener('pointerdown', event => {
    if (clickTimer && !thresholdDisplay.contains(event.target)) cancelPendingClick();
  }, true);
  thresholdDisplay.onclick = () => {
    if (clickTimer) { cancelPendingClick(); return; }
    const profile = state.selected, key = compressionKey();
    clickTimer = setTimeout(() => {
      clickTimer = 0;
      if (profile !== state.selected || key !== compressionKey() || !selected()) return;
      thresholdInput.dataset.provider = selected().provider;
      thresholdDisplay.classList.add('hidden'); thresholdInput.classList.remove('hidden');
      thresholdInput.value = compactThreshold; thresholdInput.dataset.original = String(compactThreshold); thresholdInput.focus(); thresholdInput.select();
    }, 220);
  };
  thresholdDisplay.ondblclick = () => {
    cancelPendingClick();
    if (!selected()) return;
    autoCompactEnabled = !autoCompactEnabled;
    syncThresholdVisual();
    void changeComposerSetting({ autoCompact: autoCompactEnabled });
  };
  thresholdInput.onblur = () => {
    compactThreshold = Math.min(100, Math.max(1, Math.round(Number(thresholdInput.value)) || compactThreshold));
    thresholdInput.value = compactThreshold; syncThresholdVisual();
    thresholdInput.classList.add('hidden'); thresholdDisplay.classList.remove('hidden');
    const provider = thresholdInput.dataset.provider;
    if (compactThreshold === Number(thresholdInput.dataset.original)) return syncCompressionSettings();
    void composerDefaults.saveThreshold(provider, compactThreshold).catch(error => {
      syncCompressionSettings();
      toast(error, { prefix: '压缩阈值保存失败：', suffix: '' });
    });
    if (selected()?.provider !== provider) syncCompressionSettings();
  };
  thresholdInput.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation();
    if (event.key === 'Escape') thresholdInput.value = compactThreshold;
    thresholdInput.blur();
  };
  return { compactElapsed, syncCompressionSettings };
}
