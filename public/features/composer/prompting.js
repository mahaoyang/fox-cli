import { backgroundPrefix, backgroundError, parseBackgrounds } from '../../../shared/policies/background-request.js';
import { QUEUE_BUSY, RESULT_UNCONFIRMED } from '../../../shared/contracts/errors.js';
import { compactionText } from '../../../shared/policies/compaction.js';
import { createComposerHistory } from './history-controller.js';
import { createQueueView } from './queue-view.js';
import { createStagingQueue } from './staging-queue.js';
import { createQueueClient } from '../../core/queue-client.js';
import { restoreRunningTask } from '../../core/session-activity.js';
import { runCompaction } from './compaction.js';
import { sessionCreationSettings } from '../../../shared/policies/settings.js';
import { createChatStorage } from './chat-storage.js';
import { captureUserInput } from './user-input.js';
import { hasPendingAttachments, resolvePendingAttachments, stripPendingTokens } from './pending-attachments.js';
import { $, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';

// Sending prompts: compaction requests, the per-session queue, session creation on first send, and draft/work persistence.
export function createPrompting({ clearConversation, isClearing, annotations, state, selected, activityFor, resources, composerDefaults, acceptInit, acceptSession, cancelReply, changeModel, openModels, refreshCredits, replaceHistory, currentHistoryVersion, sessionLoads, renderMessages, renderUsage, renderSaveStatus, renderCancelReply, applyPendingModelOptions, ensureConnected, focusPromptInput, applyCreatedSession, renderSessions, conversationScope, sessionTools }) {
  async function compactSession(clearInput = false) {
    if (state.busy) return toast('请等待当前回复完成');
    const item = selected();
    if (!item?.sessionId || item.status !== 'running') return;
    if (clearInput) $('#prompt-input').value = ''; saveDraft();
    state.busy = true; state.compacting = true;
    const current = conversationScope.capture();
    const originalSession = item.sessionId, key = queueKey(), activity = activityFor(key);
    state.compactStartedAt = Date.now();
    renderMessages(true);
    try {
      const data = await runCompaction(item.id, originalSession);
      if (!current()) return;
      if (!['completed', 'failed', 'cancelled', 'unconfirmed'].includes(data.status)) {
        state.messages.push({ role: 'status', text: compactionText(data) });
      }
    } catch (e) { if (current()) state.messages.push({ role: 'status', text: `压缩失败：${e.message}` }); }
    finally {
      activity.busy = false; activity.compacting = false; activity.cancelRequested = false; restoreRunningTask(activity);
      if (!current()) return;
      await applyPendingModelOptions();
      if (!current()) return;
      renderUsage(); renderMessages(true);
    }
  }
  async function requestCompression() {
    const target = selected(), key = queueKey(), current = conversationScope.capture();
    if (!key) return;
    if (!state.busy && !await applyPendingModelOptions()) return;
    if (!current()) return;
    const entries = activeQueue();
    if (state.busy || state.queueDraining || entries.length) {
      if (!promptQueues.has(key)) promptQueues.set(key, entries);
      entries.push({ id: crypto.randomUUID(), kind: 'compact', text: '压缩' });
      persistChatWork();
      renderQueue();
      if (!await resources.flush()) {
        reportQueueAttention(key, '队列尚未保存，请等待保存完成');
        return;
      }
      if (shouldResumeQueue(key)) await queueClient.wake(target, target.sessionId);
      return;
    }
    await compactSession(false);
  }
  const bgButton = $('#background-request');
  bgButton.onmousedown = event => event.preventDefault();
  bgButton.onclick = () => {
    const input = $('#prompt-input');
    if (input.disabled) return;
    const text = input.value;
    const hasFocus = document.activeElement === input;
    const start = hasFocus ? input.selectionStart : text.length;
    const end = hasFocus ? input.selectionEnd : text.length;
    input.focus();
    if (parseBackgrounds(text).some(task => task.closed && start < task.end && end > task.start)) {
      return toast('请在已有后台任务之外添加');
    }
    const wrapped = backgroundPrefix + text.slice(start, end) + '】';
    input.setRangeText(wrapped, start, end);
    if (start === end) input.setSelectionRange(start + backgroundPrefix.length);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  $('#compact-button').onclick = requestCompression;
  const stagingQueue = createStagingQueue({
    onChange: key => { if (queueKey() === key) renderQueue(); },
  });
  function queueStagedPrompt(key, target, sent, text, initialText = text) {
    if (!annotations.begin(sent)) return;
    consumeSnapshot(sent);
    const current = conversationScope.capture();
    const content = captureUserInput(text);
    stagingQueue.enqueue(key, {
      text,
      resolve: async () => {
        if (initialText !== text && hasPendingAttachments(initialText)) await resolvePendingAttachments(initialText);
        return content.resolve();
      },
      commit: (resolvedText, handoff) => addPromptToQueue(resolvedText, target, {
        requestId: sent.id,
        isCanceled: handoff.isCanceled,
        onQueued: () => {
          handoff.onQueued();
          void promptHistory.record(resolvedText, target);
        },
      }),
      onError: async (error, resolvedText, isCanceled) => {
        let body = stripPendingTokens(sent.body);
        if (resolvedText !== undefined) body = await resolvePendingAttachments(sent.body).catch(() => body);
        if (isCanceled() || !resources.records.has(sent.key)) return;
        annotations.restoreSubmission(sent);
        restoreDraft(sent.key, body);
        if (current()) toast(error);
      },
      onFinally: () => annotations.end(sent),
    });
  }
  async function promptRequest(item, text, queued, sessionId = item.sessionId, requestId = crypto.randomUUID()) {
    const safeText = hasPendingAttachments(text) ? await resolvePendingAttachments(text) : text;
    const key = `${item.id}:${sessionId}`, activity = activityFor(key);
    activity.localRequest = true; activity.replyPending = true; activity.cancelRequested = false; renderCancelReply();
    try {
      return await api(`/api/instances/${item.id}/prompt`, 'POST', { text: safeText, queued, sessionId, requestId });
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      const query = new URLSearchParams({ sessionId, taskId: requestId });
      const task = await api(`/api/instances/${item.id}/tasks?${query}`, 'GET', undefined, { timeout: 3000, retry: false }).catch(() => null);
      if (task?.status === 'succeeded' || task?.status === 'cancelled') return { result: task.result };
      if (task?.status === 'failed') throw new Error(task.error);
      throw Object.assign(new Error(task?.error || error.message), { code: RESULT_UNCONFIRMED });
    } finally { activity.localRequest = false; activity.replyPending = false; restoreRunningTask(activity); if (queueKey() === key) renderCancelReply(); }
  }
  async function executePrompt(text, queued = false, sent = null, optimisticMessage = null) {
    if (!text || (!optimisticMessage && state.busy)) return; const item = selected(); if (!item || item.status !== 'running') return toast('请先连接');
    if (!item.sessionId) return toast('请先新建会话');
    const current = conversationScope.capture();
    if (!await applyPendingModelOptions() || !current()) return;
    if (text === '/compact') { if (!queued) $('#prompt-input').value = ''; saveDraft(); await requestCompression(); return; }
    if (text === '/model') { if (!queued && sent) consumeSnapshot(sent); saveDraft(); openModels(); return; }
    if (text.startsWith('/model ')) { openModels(); await changeModel(text.slice(7).trim()); if (!current()) return; if (!queued && sent) consumeSnapshot(sent); saveDraft(); return; }
    const displayed = optimisticMessage || { role: 'user', text };
    if (!optimisticMessage) {
      if (sent && !queued) consumeSnapshot(sent);
      if (!queued && !sent) $('#prompt-input').value = ''; saveDraft(); state.messages.push(displayed); state.busy = true; renderMessages(true);
    }
    if (text === '/help') { if (sent && queued) consumeSnapshot(sent); state.messages.push({ role: 'assistant', text: `快捷命令\n${state.commands.map(c => `${c.name}  ${c.description}`).join('\n')}\n\n其他 / 命令作为文本发送，具体支持由当前 CLI 决定。` }); state.busy = false; renderMessages(true); renderQueue(); return 'completed'; }

    const sessionId = item.sessionId, key = `${item.id}:${sessionId}`, activity = activityFor(key);
    const mode = text.match(/^\/mode\s+(\S+)$/);
    let outcome, deferred = false;
    try {
      if (mode) await api(`/api/instances/${item.id}/mode`, 'POST', { modeId: mode[1], sessionId, requestId: sent?.id });
      if (!mode) {
        await sessionTools.flushMounts(item.id, sessionId);
        const response = await promptRequest(item, text, queued, sessionId, sent?.id);
        outcome = response.result?.stopReason;
        if (sent && queued) consumeSnapshot(sent);
        if (outcome === 'cancelled') activity.cancelRequested = true;
      } else {
        outcome = 'end_turn';
        if (sent && queued) consumeSnapshot(sent);
        if (current()) state.messages.push({ role: 'assistant', text: `已切换模式：${mode[1]}` });
      }
    } catch (e) {
      if (e.code === QUEUE_BUSY && sent && !queued) {
        if (current()) {
          const index = state.messages.indexOf(displayed);
          if (index >= 0) state.messages.splice(index, 1);
          renderMessages(true);
        }
        try {
          await addPromptToQueue(text, { ...item, sessionId }, { requestId: sent.id });
          deferred = true;
        } catch (error) {
          e = error;
        }
      }
      if (!deferred) reportPromptFailure(e, sent, queued, activity, current, text);
    }
    const cancelled = activity.cancelRequested;
    activity.busy = false;
    if (!deferred || !activity.serverTask) activity.cancelRequested = false;
    restoreRunningTask(activity);
    if (deferred) {
      if (current()) { renderCancelReply(); renderQueue(); }
      return 'queued';
    }
    if (!current()) return cancelled ? 'cancelled' : 'completed';
    const last = [...state.messages].reverse().find(m => m.role === 'assistant'); if (last) last.final = true;
    await applyPendingModelOptions();
    if (!current()) return cancelled ? 'cancelled' : 'completed';
    renderCancelReply(); renderMessages(true); renderQueue(); refreshCredits();
    return cancelled ? 'cancelled' : 'completed';
  }

  function reportPromptFailure(e, sent, queued, activity, current, text) {
    const unconfirmed = e.code === RESULT_UNCONFIRMED;
    if (sent && !queued && unconfirmed) consumeSnapshot(sent);
    if (sent && !queued && !unconfirmed) {
      annotations.restoreSubmission(sent);
      restoreDraft(sent.key, sent.body);
    }
    if ((unconfirmed || !activity.cancelRequested) && current()) {
      state.messages.push({ role: 'assistant', text: unconfirmed ? e.message : `请求失败：${e.message}`, error: !unconfirmed });
      if (!sent && /rate.?limit|too many requests|throttl|sending requests faster/i.test(String(e.message || '')) && !$('#prompt-input').value.trim()) {
        // A provider throttle is an explicit rejection. Keep the text available
        // for retry instead of making the user reconstruct a cleared draft.
        $('#prompt-input').value = text;
        saveDraft();
        toast('请求受到限流，消息已保留在输入框；请稍后重试。');
      }
    }
  }

  const { consumeDraft, restoreDraft, promptQueues, saveDraft, syncDraft, persistChatWork, clearChatWork: clearStoredWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment } = createChatStorage({
    draftGroupFor(key) {
      const split = key.indexOf(':');
      const profile = state.instances.find(item => item.id === key.slice(0, split));
      return profile?.conversations?.find(entry => entry.sessionId === key.slice(split + 1))?.handoffGroup;
    },
    selected, resources, annotations,
    getQueueEditor: () => queueView.getEditor(),
    clearQueueEditor: () => queueView.clearEditor(),
  });


  function captureSnapshot() {
    const item = selected();
    return annotations.snapshot(`${item?.id}:${item?.sessionId || '@new'}`, $('#prompt-input').value);
  }
  function prepareSnapshot(sent) {
    const error = backgroundError(sent.text);
    if (error) { toast(error); return null; }
    if (captureUserInput(sent.text).status === 'failed') { toast('请移除上传失败的附件，再重新粘贴或发送'); return null; }
    if (sent.text.length > 200000) { toast('正文与批注合计过长，请分批发送；草稿已保留'); return null; }
    return sent;
  }
  function consumeSnapshot(sent) {
    annotations.consume(sent);
    consumeDraft(sent.key, sent.body);
  }
  function queueKey() { const item = selected(); return item?.sessionId ? `${item.id}:${item.sessionId}` : null; }
  function activeQueue() { return promptQueues.get(queueKey()) || []; }
  function pendingQueue() { return stagingQueue.list(queueKey()); }
  // Edit locks the server still holds because saving or releasing them failed.
  const heldEdits = new Map();
  const queueView = createQueueView({ state, selected, activityFor, activeQueue, pendingQueue, cancelPending: entry => stagingQueue.cancel(queueKey(), entry.id), captureView: conversationScope.capture, persistChatWork, ensureSession, beginEdit: async entry => {
    const item = selected(), sessionId = item.sessionId, editToken = crypto.randomUUID();
    try { await queueClient.pause(item, sessionId, 'editing', entry?.id, editToken); }
    catch (error) { toast(error); return null; }
    // The server drops the lock of a page that stops renewing it (reload, crash).
    let renewal;
    const renew = () => { clearInterval(renewal); renewal = setInterval(() => queueClient.renewEditing(item, sessionId, entry?.id, editToken).catch(() => {}), 30_000); };
    renew();
    return async (failure = null) => {
      clearInterval(renewal);
      const key = `${item.id}:${sessionId}`;
      try {
        if (failure) await queueClient.pause(item, sessionId);
        await queueClient.finishEditing(item, sessionId, editToken);
        if (failure) reportQueueAttention(key, `队列编辑未保存：${failure.message}`);
      } catch (error) {
        renew();
        heldEdits.set(key, { editToken, renew, stop: () => clearInterval(renewal) });
        reportQueueAttention(key, `队列编辑未保存，点击继续可重试：${error.message}`);
      }
    };
  } });
  function renderQueue() { queueView.renderQueue(); renderSaveStatus(); }
  $('#queue-resume').onclick = async () => {
    const item = selected(), sid = item?.sessionId;
    if (!sid) return;
    const button = $('#queue-resume');
    button.disabled = true;
    try {
      if (activityFor(`${item.id}:${sid}`).queueMayContinue !== false) await queueClient.pause(item, sid);
      else {
        const key = `${item.id}:${sid}`, held = heldEdits.get(key);
        if (held) {
          held.stop();
          try { await queueClient.finishEditing(item, sid, held.editToken); }
          catch (error) { held.renew(); throw error; }
          if (heldEdits.get(key) === held) heldEdits.delete(key);
        }
        await queueClient.resume(item, sid);
      }
    } catch (error) { toast(error); }
    finally { button.disabled = false; }
  };
  function shouldResumeQueue(key) {
    return activityFor(key).queueMayContinue !== false;
  }
  async function addPromptToQueue(text, target, { sent, requestId = sent?.id, isCanceled, onQueued } = {}) {
    const sessionId = target?.sessionId;
    if (!text || !sessionId || !requestId) return;
    const key = `${target.id}:${sessionId}`;
    const current = conversationScope.capture();
    if (sent && !annotations.begin(sent)) return;
    try {
      try {
        await sessionTools.flushMounts(target.id, sessionId);
      } catch (error) {
        if (!sent) throw error;
        if (current()) toast(error);
        return;
      }
      if (isCanceled?.() || !resources.records.has(key)) return;
      const queue = promptQueues.get(key) || [];
      if (!queue.some(entry => entry.id === requestId)) queue.push({ id: requestId, text });
      promptQueues.set(key, queue);
      if (sent) consumeSnapshot(sent);
      persistChatWork();
      if (onQueued) onQueued();
      else if (queueKey() === key) renderQueue();
      if (!await resources.flush()) {
        reportQueueAttention(key, '队列尚未保存，请等待保存完成');
        return;
      }
      if (shouldResumeQueue(key)) void queueClient.wake(target, sessionId);
    } finally {
      if (sent) annotations.end(sent);
    }
  }
  async function ensureSession(item, { optimistic = false, pendingUserMessage = null } = {}) {
    if (!item || selected()?.id !== item.id) return false;
    const originalSessionId = item.sessionId, isCurrent = conversationScope.capture();
    try { await (originalSessionId ? composerDefaults.flush(item) : composerDefaults.refresh(item)); } catch (error) { if (isCurrent()) toast(error, { prefix: '默认值尚未保存：', suffix: '' }); return false; }
    const creationSettings = item && !originalSessionId ? sessionCreationSettings(item.settings) : null;
    const restoring = sessionLoads.get(`${item?.id}:${originalSessionId}`);
    if (restoring) {
      try { await restoring; } catch (error) { if (isCurrent()) toast(error); return false; }
    }
    if (!item || !isCurrent()) return false;
    const needsReplay = item.conversations?.find(entry => entry.sessionId === originalSessionId)?.disconnected;
    if (!await ensureConnected(item) || !isCurrent()) return false;
    if (item.sessionId) {
      if (item.status === 'running' && ((optimistic && !needsReplay) || (!optimistic && state.busy))) return true;
      const sessionId = item.sessionId;
      try {
        const entry = await api(`/api/instances/${item.id}/select-session`, 'POST', { sessionId, connect: true, historyPage: true, historyVersion: currentHistoryVersion() });
        if (!isCurrent()) return false;
        if (entry.init) acceptInit(entry.init);
        acceptSession(entry.session);
        if (Array.isArray(entry.events)) {
          replaceHistory(entry);
          if (pendingUserMessage) state.messages.push(pendingUserMessage);
          renderMessages(true);
        }
        return true;
      } catch (error) { if (isCurrent()) toast(error); return false; }
    }
    if (state.busy) return false;
    const input = $('#prompt-input');
    const key = queueKey() || `${item.id}:@new`, activity = activityFor(key);
    activity.busy = true; input.disabled = true;
    let activated = false;
    try {
      await sessionTools.flushMounts(item.id, null);
      if (!isCurrent()) return false;
      const data = await api(`/api/instances/${item.id}/sessions`, 'POST', { cwd: '', settings: creationSettings, sourceSessionId: null });
      activated = isCurrent();
      applyCreatedSession(item, data, activated);
      return activated;
    } catch (e) { if (isCurrent()) toast(e, { prefix: '自动创建会话失败：', suffix: '' }); return false; }
    finally { activity.busy = false; renderSessions(); if (activated || isCurrent()) focusPromptInput(); }
  }
  function clearQueueNoticeTimer(activity, field) {
    const timerKey = `${field}Timer`;
    if (activity[timerKey]) {
      clearTimeout(activity[timerKey]);
      activity[timerKey] = null;
    }
  }
  function scheduleQueueNoticeDismiss(key, field, message, onDismiss, delayMs = 6000) {
    const activity = activityFor(key);
    clearQueueNoticeTimer(activity, field);
    if (!message) return;
    activity[`${field}Timer`] = setTimeout(() => {
      activity[`${field}Timer`] = null;
      if (activity[field] !== message) return;
      activity[field] = '';
      onDismiss?.();
      if (queueKey() === key) renderQueue();
    }, delayMs);
  }
  function reportQueueAttention(key, message) {
    const activity = activityFor(key);
    activity.queueAttention = message;
    scheduleQueueNoticeDismiss(key, 'queueAttention', message);
    if (queueKey() === key) renderQueue();
  }
  const queueClient = createQueueClient({
    api, resources, persist: persistChatWork, onSnapshot: acceptQueueSnapshot,
    report: (error, key) => reportQueueAttention(key, error.message),
  });
  function acceptQueueSnapshot(item, data) {
    const key = `${item.id}:${data.sessionId}`, activity = activityFor(key);
    if (activity.queueGeneration === data.generation && (activity.queueRevision || 0) > data.revision) return;
    activity.queueGeneration = data.generation; activity.queueRevision = data.revision;
    if (data.workState) {
      resources.accept(key, data.workState);
      const entry = item.conversations?.find(entry => entry.sessionId === data.sessionId);
      if (entry) entry.workState = data.workState;
    }
    const result = data.workState?.lastQueueResult || data.result;
    const resultMsg = result?.status === 'unconfirmed' && result.kind !== 'compact' ? result.error || '队列任务结果待核实' : '';
    const resultSig = resultMsg ? `${result.id || result.finishedAt || result.updatedAt || ''}:${resultMsg}` : '';
    if (!resultMsg) {
      clearQueueNoticeTimer(activity, 'queueResultAttention');
      activity.queueResultAttention = '';
    } else if (activity.dismissedResultAttention !== resultSig) {
      activity.queueResultAttention = resultMsg;
      scheduleQueueNoticeDismiss(key, 'queueResultAttention', resultMsg, () => {
        activity.dismissedResultAttention = resultSig;
      });
    }
    if (data.enabled) {
      clearQueueNoticeTimer(activity, 'queueAttention');
      activity.queueAttention = '';
    }
    activity.queueMayContinue = data.enabled;
    activity.queuePauseReason = data.pauseReason || null;
    activity.queueDraining = data.draining;
    if (queueKey() === key) { syncDraft(); renderQueue(); renderUsage(); }
  }
  async function drainQueue() {
    if (!state.queueMayContinue || !activeQueue().length) return;
    return queueClient.wake(selected(), selected()?.sessionId);
  }
  const submitting = new Set();
  async function sendPrompt() {
    const initial = captureSnapshot();
    if (submitting.has(initial.key) || isClearing(initial.key) || !initial.text) return;
    if (initial.body.trim() === '/clear') return clearConversation({ slash: true });
    if (!prepareSnapshot(initial)) return;
    submitting.add(initial.key);
    try {
      const item = selected();
      const hadSession = Boolean(item?.sessionId);
      const waitingForAttachments = hasPendingAttachments(initial.text);
      if (item?.sessionId && initial.text !== '/compact' && (waitingForAttachments || stagingQueue.has(initial.key))) {
        queueStagedPrompt(initial.key, { ...item }, initial, initial.text);
        return;
      }
      const canOptimistic = !!(
        item?.sessionId &&
        !state.busy &&
        !state.queueDraining &&
        !activeQueue().length &&
        !stagingQueue.has(initial.key) &&
        !resources.get(initial.key).pendingModelOptions &&
        !['/compact', '/model', '/clear', '/help'].includes(initial.text) &&
        !initial.text.startsWith('/model ') &&
        !/^\/mode\s+\S+\s+[\s\S]+$/.test(initial.text)
      );
      if (canOptimistic) {
        const sent = initial;
        const text = sent.text, key = `${item.id}:${item.sessionId}`, activity = activityFor(key);
        const current = conversationScope.capture();
        if (!annotations.begin(sent)) return;
        consumeSnapshot(sent);
        const optimisticMessage = { role: 'user', text };
        state.messages.push(optimisticMessage);
        activity.busy = true;
        renderMessages(true);
        renderCancelReply();
        submitting.delete(initial.key);
        try {
          void promptHistory.record(text, item);
          if (current() && await ensureSession(item, { optimistic: true, pendingUserMessage: optimisticMessage }) && current()) {
            const result = await executePrompt(text, false, sent, optimisticMessage);
            if (result) return;
          }
          annotations.restoreSubmission(sent);
          restoreDraft(sent.key, sent.body);
          activity.busy = false;
          restoreRunningTask(activity);
          if (queueKey() === key) {
            const idx = state.messages.indexOf(optimisticMessage);
            if (idx >= 0) state.messages.splice(idx, 1);
            renderCancelReply();
            renderMessages(true);
          }
        } finally { annotations.end(sent); }
        return;
      }
      if (!await ensureSession(item)) return;
      const key = queueKey();
      // First creation migrates the draft and may replace attachment placeholders.
      const sent = hadSession ? initial : prepareSnapshot(captureSnapshot());
      if (!sent?.text) return;
      const text = sent.text;
      if (text === '/compact') { consumeSnapshot(sent); await requestCompression(); return; }
      if (waitingForAttachments || hasPendingAttachments(text) || stagingQueue.has(key)) {
        queueStagedPrompt(key, { ...selected() }, sent, text, initial.text);
        return;
      }
      if (state.busy || state.queueDraining || activeQueue().length || /^\/mode\s+\S+\s+[\s\S]+$/.test(text)) {
        void promptHistory.record(text, item);
        await addPromptToQueue(text, selected(), { sent }); return;
      }
      if (!annotations.begin(sent)) return;
      submitting.delete(initial.key);
      try {
        void promptHistory.record(text, item);
        await executePrompt(text, false, sent);
      } finally { annotations.end(sent); }
    } finally { submitting.delete(initial.key); }
  }
  const promptHistory = createComposerHistory({ input: $('#prompt-input'), selected, confirm: text => {
    const input = $('#prompt-input');
    input.value = text; saveDraft();
  } });
  $('#prompt-input').addEventListener('keydown', e => {
    if (promptHistory.handle(e)) return;
    if (e.isComposing) return;
    if (e.key === 'Escape' && (state.replyPending || state.compacting || state.busy)) { e.preventDefault(); e.stopPropagation(); cancelReply(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      void sendPrompt();
    }
  });
  $('#cancel-reply').onclick = cancelReply;
  // The contenteditable grows intrinsically; CSS caps its height and enables scrolling.
  $('#prompt-input').addEventListener('input', event => { if (!event.isComposing) saveDraft(); });
  $('#prompt-input').addEventListener('compositionend', saveDraft);
  function clearChatWork(profileId, sessionId) {
    clearStoredWork(profileId, sessionId);
    stagingQueue.discard(profileId, sessionId);
  }
  return { stagedCount: key => stagingQueue.list(key).length, waitForStaged: stagingQueue.wait, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment, queueKey, hasQueued: () => activeQueue().length + pendingQueue().length > 0, renderQueue, ensureSession, acceptQueueSnapshot, reportQueueAttention, drainQueue };
}
