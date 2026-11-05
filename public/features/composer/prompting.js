import { bindAutoCompact } from '../composer/auto-compact.js';
import { createQueueView } from '../composer/queue-view.js';
import { createQueueClient } from '../../core/queue-client.js';
import { restoreRunningTask } from '../../modules/session-activity.js';
import { runCompaction } from '../../modules/compaction.js';
import { sessionCreationSettings } from '../../../shared/policies/settings.js';
import { extensions } from '../../../shared/policies/providers.js';
import { createChatStorage } from '../../modules/chat-storage.js';
import { $, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';

// Sending prompts: compaction requests, the per-session queue, steering, session creation on first send, and draft/work persistence.
export function createPrompting({ state, selected, activityFor, resources, composerDefaults, compression, acceptInit, acceptSession, cancelReply, changeModel, compressionKey, compressionLocked, lockCompression, openModels, refreshCredits, replayHistory, sessionDialogScope, sessionLoads, renderMessages, renderUsage, renderSaveStatus, renderCancelReply, refreshContext, applyPendingModelOptions, ensureConnected, supports, focusPromptInput, applyCreatedSession, renderSessions, conversationScope }) {
  async function compactSession(clearInput = false) {
    if (state.busy) return toast('请等待当前回复完成');
    const item = selected();
    if (!item?.sessionId || item.status !== 'running') return;
    if (clearInput) $('#prompt-input').value = ''; saveDraft();
    state.busy = true; state.compacting = true; state.queueMayContinue = false; lockCompression(compressionKey());
    const originalSession = item.sessionId, key = queueKey(), activity = activityFor(key);
    state.compactStartedAt = performance.now();
    renderMessages(true);
    try {
      const data = await runCompaction(item.id, originalSession);
      activity.queueMayContinue = data.status === 'completed';
      if (queueKey() !== key) return;
      const text = data.status === 'completed' ? '上下文已压缩' : data.status === 'failed' ? `压缩失败${data.error ? `：${typeof data.error === 'string' ? data.error : JSON.stringify(data.error)}` : ''}` : data.status === 'cancelled' ? '压缩已取消' : '压缩结果未确认，未收到完成通知';
      if (!['completed', 'failed', 'cancelled', 'unconfirmed'].includes(data.status)) state.messages.push({ role: 'status', text });
      state.queueMayContinue = data.status === 'completed';
    } catch (e) { if (queueKey() === key) state.messages.push({ role: 'status', text: `压缩失败：${e.message}` }); }
    finally {
      activity.busy = false; activity.compacting = false; activity.cancelRequested = false; restoreRunningTask(activity);
      if (queueKey() !== key) return;
      await applyPendingModelOptions();
      refreshContext();
      $('#compact-button').textContent = '压缩'; renderUsage(); renderMessages(true);
    }
  }
  async function requestCompression() {
    const key = queueKey();
    if (!key) return;
    if (!state.busy && !await applyPendingModelOptions()) return;
    if (queueKey() !== key) return;
    const entries = activeQueue();
    if (state.busy || state.queueDraining || entries.length) {
      if (!promptQueues.has(key)) promptQueues.set(key, entries);
      entries.unshift({ id: crypto.randomUUID(), kind: 'compact', text: '压缩' });
      renderQueue();
      if (!state.cancelRequested) await queueClient.resume(selected(), selected()?.sessionId);
      return;
    }
    await compactSession(false);
  }
  $('#compact-button').onclick = async () => { await requestCompression(); await drainQueue(); };
  async function promptRequest(item, text, queued, sessionId = item.sessionId) {
    const key = `${item.id}:${sessionId}`, activity = activityFor(key);
    activity.localRequest = true; activity.replyPending = true; activity.cancelRequested = false; renderCancelReply();
    try { return await api(`/api/instances/${item.id}/prompt`, 'POST', { text, queued, sessionId }); }
    finally { activity.localRequest = false; activity.replyPending = false; restoreRunningTask(activity); if (queueKey() === key) renderCancelReply(); }
  }
  async function executePrompt(text, queued = false) {
    if (!text || state.busy) return; const item = selected(); if (!item || item.status !== 'running') return toast('请先连接');
    if (!item.sessionId) return toast('请先新建会话');
    const targetKey = queueKey();
    if (!await applyPendingModelOptions() || queueKey() !== targetKey) return;
    if (text === '/compact') { if (!queued) $('#prompt-input').value = ''; saveDraft(); await requestCompression(); return; }
    if (text === '/model') { if (!queued) $('#prompt-input').value = ''; saveDraft(); openModels(); return; }
    if (text.startsWith('/model ')) { openModels(); await changeModel(text.slice(7).trim()); if (!queued) $('#prompt-input').value = ''; saveDraft(); return; }
    if (text === '/clear') {
      if (!queued) $('#prompt-input').value = '';
      saveDraft(); persistChatWork();
      if (!await resources.flush()) return toast('保存中...');
      if (queueKey() !== targetKey) return;
      state.busy = true; state.queueMayContinue = false;
      const previousId = item.sessionId, activity = activityFor(), isCurrent = conversationScope.capture();
      try {
        const data = await api(`/api/instances/${item.id}/clear`, 'POST', { sessionId: previousId, trustAllTools: item.conversations?.find(entry => entry.sessionId === previousId)?.trustAllTools !== false });
        item.conversations = (item.conversations || []).filter(entry => entry.sessionId !== previousId);
        applyCreatedSession(item, { ...data, previousSessionId: previousId }, isCurrent());
        if (data.warning) toast(data.warning);
      } catch (e) { toast(e); }
      finally { activity.busy = false; renderCancelReply(); renderQueue(); focusPromptInput(); }
      return;
    }
    if (!queued) $('#prompt-input').value = ''; saveDraft(); state.messages.push({ role: 'user', text }); state.busy = true; renderMessages(true);
    if (text === '/help') { state.queueMayContinue = true; state.messages.push({ role: 'assistant', text: `快捷命令\n${state.commands.map(c => `${c.name}  ${c.description}`).join('\n')}\n\n其他 / 命令作为文本发送，具体支持由当前 CLI 决定。` }); state.busy = false; renderMessages(true); renderQueue(); return 'completed'; }

    const sessionId = item.sessionId, key = `${item.id}:${sessionId}`, activity = activityFor(key);
    const mode = text.match(/^\/mode\s+(\S+)(?:\s+([\s\S]+))?$/);
    let outcome;
    try {
      if (mode) await api(`/api/instances/${item.id}/mode`, 'POST', { modeId: mode[1], sessionId });
      if (!mode || mode[2]) {
        const response = await promptRequest(item, mode ? mode[2] : text, queued, sessionId);
        outcome = response.result?.stopReason;
        if (outcome === 'cancelled') activity.cancelRequested = true;
      } else {
        outcome = 'end_turn';
        if (queueKey() === key) state.messages.push({ role: 'assistant', text: `已切换模式：${mode[1]}` });
      }
    } catch (e) {
      if (!activity.cancelRequested && queueKey() === key) state.messages.push({ role: 'assistant', text: `请求失败：${e.message}`, error: true });
    }
    const cancelled = activity.cancelRequested;
    activity.busy = false; activity.cancelRequested = false; restoreRunningTask(activity);
    activity.queueMayContinue = !cancelled && outcome === 'end_turn';
    if (queueKey() !== key) return cancelled ? 'cancelled' : 'completed';
    state.queueMayContinue = activity.queueMayContinue;
    const last = [...state.messages].reverse().find(m => m.role === 'assistant'); if (last) last.final = true;
    await applyPendingModelOptions(); renderCancelReply(); renderMessages(true); renderQueue(); refreshCredits();
    return cancelled ? 'cancelled' : 'completed';
  }

  const { promptQueues, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment } = createChatStorage({
    selected, resources,
    getQueueEditor: () => queueView.getEditor(),
    clearQueueEditor: () => queueView.clearEditor(),
  });


  function queueKey() { const item = selected(); return item?.sessionId ? `${item.id}:${item.sessionId}` : null; }
  function activeQueue() { return promptQueues.get(queueKey()) || []; }
  const queueView = createQueueView({ state, selected, activityFor, activeQueue, saveDraft, persistChatWork, beginEdit: async () => {
    const item = selected(), sessionId = item.sessionId, activity = activityFor(), enabled = activity.queueMayContinue;
    try { await queueClient.pause(item, sessionId); }
    catch (error) { toast(error); return null; }
    return () => {
      if (enabled && !['failed', 'cancelled', 'unconfirmed'].includes(activity.lastTaskStatus)) void queueClient.resume(item, sessionId);
    };
  } });
  function renderQueue() { queueView.renderQueue(); renderSaveStatus(); }
  $('#queue-resume').onclick = async () => {
    if (state.busy || state.queueDraining || !activeQueue().length) return;
    if (!await ensureSession(selected())) return;
    state.queueMayContinue = true;
    drainQueue();
  };
  function addPromptToQueue(text) {
    const input = $('#prompt-input'), key = queueKey();
    if (!text || !key) return;
    if (text === '/compact') { input.value = ''; saveDraft(); void requestCompression(); return; }
    if (!promptQueues.has(key)) promptQueues.set(key, []);
    promptQueues.get(key).push({ id: crypto.randomUUID(), text });
    input.value = ''; saveDraft(); renderQueue();
    // An idle Tab starts the queue; an active turn releases it only on end_turn.
    if (!state.busy && !state.queueDraining) state.queueMayContinue = true;
    if (!state.cancelRequested) void queueClient.resume(selected(), selected()?.sessionId);
  }
  async function ensureSession(item) {
    const originalSessionId = item?.sessionId, isCurrent = conversationScope.capture();
    try { await (originalSessionId ? composerDefaults.flush(item) : composerDefaults.refresh(item)); } catch (error) { toast(error, { prefix: '默认值尚未保存：', suffix: '' }); return false; }
    const creationSettings = item && !originalSessionId ? sessionCreationSettings(item.settings) : null;
    const restoring = sessionLoads.get(`${item?.id}:${originalSessionId}`);
    if (restoring) {
      try { await restoring; } catch (error) { toast(error); return false; }
    }
    if (!item || !isCurrent()) return false;
    const needsReplay = item.conversations?.find(entry => entry.sessionId === originalSessionId)?.disconnected;
    if (!await ensureConnected(item) || !isCurrent()) return false;
    if (item.sessionId) {
      if (state.busy && item.status === 'running') return true;
      const sessionId = item.sessionId;
      try {
        const entry = await api(`/api/instances/${item.id}/select-session`, 'POST', { sessionId, connect: true });
        if (!isCurrent()) return false;
        if (entry.init) acceptInit(entry.init);
        acceptSession(entry.session);
        if (needsReplay) { state.messages = []; replayHistory(entry.events); }
        return true;
      } catch (error) { toast(error); return false; }
    }
    if (state.busy) return false;
    const input = $('#prompt-input');
    const key = queueKey() || `${item.id}:@new`, activity = activityFor(key);
    activity.busy = true; input.disabled = true;
    try {
      const data = await api(`/api/instances/${item.id}/sessions`, 'POST', { cwd: '', settings: creationSettings });
      const activate = isCurrent();
      applyCreatedSession(item, data, activate);
      return activate;
    } catch (e) { toast(e, { prefix: '自动创建会话失败：', suffix: '' }); return false; }
    finally { activity.busy = false; renderSessions(); focusPromptInput(); }
  }
  async function enqueuePrompt() {
    const text = $('#prompt-input').value.trim();
    if (!text) return;
    if (!await ensureSession(selected())) return;
    addPromptToQueue(text);
  }
  const queueClient = createQueueClient({ api, resources, persist: persistChatWork, onSnapshot: acceptQueueSnapshot, report: (error, key) => { activityFor(key).queueAttention = error.message; if (queueKey() === key) renderQueue(); } });
  function acceptQueueSnapshot(item, data) {
    const key = `${item.id}:${data.sessionId}`, activity = activityFor(key);
    if (activity.queueGeneration === data.generation && (activity.queueRevision || 0) > data.revision) return;
    activity.queueGeneration = data.generation; activity.queueRevision = data.revision;
    if (data.workState) {
      resources.accept(key, data.workState);
      const entry = item.conversations?.find(entry => entry.sessionId === data.sessionId);
      if (entry) entry.workState = data.workState;
    }
    if (data.enabled) activity.queueAttention = '';
    activity.queueMayContinue = data.enabled;
    activity.queueDraining = data.draining;
    if (queueKey() === key) { syncDraft(); renderQueue(); renderUsage(); }
  }
  async function drainQueue() {
    if (!state.queueMayContinue || !activeQueue().length) return;
    return queueClient.resume(selected(), selected()?.sessionId);
  }
  const steeringRequests = new Set();
  async function steerPrompt() {
    const input = $('#prompt-input'), text = input.value.trim(), item = selected();
    if (!text || !item?.sessionId || !state.replyPending || state.cancelRequested || state.compacting) return;
    const sessionId = item.sessionId, key = `${item.id}:${sessionId}`;
    if (steeringRequests.has(key)) return;
    if (!extensions(state.initialized).includes('_session/steer')) return addPromptToQueue(text);
    steeringRequests.add(key);
    try {
      await api(`/api/instances/${item.id}/steer`, 'POST', { text, sessionId });
      // Acknowledgement only means accepted; the CLI decides when to consume it.
      // Never clear another session's draft after a delayed acknowledgement.
      if (selected()?.id === item.id && selected()?.sessionId === sessionId && input.value.trim() === text) { input.value = ''; saveDraft(); }
    } catch (error) { toast(error); }
    finally { steeringRequests.delete(key); }
  }
  async function sendPrompt() {
    const input = $('#prompt-input'), text = input.value.trim();
    if (!text) return;
    const item = selected();
    if (!await ensureSession(item)) return;
    if (text === '/compact') { input.value = ''; saveDraft(); await requestCompression(); return; }
    // Preserve queued work when sending while another operation is busy.
    if (state.busy || state.queueDraining || activeQueue().length) {
      addPromptToQueue(text);
      return;
    }
    state.queueMayContinue = false;
    const key = queueKey();
    await executePrompt(text);
    if (queueKey() === key) await drainQueue();
  }
  $('#prompt-input').addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Escape' && state.replyPending) { e.preventDefault(); e.stopPropagation(); cancelReply(); return; }
    if (e.key === 'Tab' && !e.shiftKey && e.currentTarget.value.trim()) { e.preventDefault(); enqueuePrompt(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (e.currentTarget.value.trim() === '/compact') sendPrompt(); else if (state.replyPending) steerPrompt(); else sendPrompt();
    }
  });
  $('#cancel-reply').onclick = cancelReply;
  // The contenteditable grows intrinsically; CSS caps its height and enables scrolling.
  $('#prompt-input').addEventListener('input', () => { saveDraft(); });
  const autoCompact = bindAutoCompact({
    input: $('#prompt-input'),
    // Getters, so the per-keystroke check only pays for the lookups it actually reaches.
    snapshot: () => ({
      get enabled() { return compression.autoCompact(); },
      get usage() { return state.contextUsage; },
      get threshold() { return compression.threshold(); },
      get key() { return compressionKey(); },
      // A reply in progress no longer blocks: the compaction is queued behind it. A queued compaction (manual or auto) blocks another, so none run back to back.
      get busy() { return state.compacting; },
      get queued() { const queue = activeQueue(); return queue.some(entry => entry.kind === 'compact') || (!state.busy && (state.queueDraining || queue.length > 0)); },
      get blocked() { return compressionLocked(compressionKey()); },
      get supported() { return supports('compact'); },
      get running() { return selected()?.status === 'running'; },
    }),
    // Same path as the compress button: queued at the front behind a running reply, immediate when idle.
    compact: async () => { await requestCompression(); await drainQueue(); },
  });
  $('#session-tab-new').onclick = async () => {
    sessionDialogScope.invalidate();
    const item = selected(), isCurrent = conversationScope.capture(), dialogCurrent = sessionDialogScope.capture();
    try { await composerDefaults.refresh(item); } catch (error) { toast(error, { prefix: '默认值读取失败：', suffix: '' }); return; }
    if (!item || !isCurrent() || !dialogCurrent()) return;
    $('#session-resize').checked = selected().settings.autoResize !== false; $('#session-auto').checked = selected().settings.autoCompact; $('#session-threshold').value = selected().settings.threshold;
    $('#session-cwd').value = ''; $('#session-trust-tools').checked = selected().settings.trustAllTools; $('#session-error').classList.add('hidden');
    $('#session-modal').classList.remove('hidden'); $('#session-cwd').focus();
  };
  $('#session-close').onclick = $('#session-cancel').onclick = () => { sessionDialogScope.invalidate(); $('#session-modal').classList.add('hidden'); };
  return { executePrompt, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, queueKey, renderQueue, ensureSession, acceptQueueSnapshot, drainQueue, usageChanged: autoCompact.usageChanged };
}
