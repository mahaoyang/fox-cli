import { QUEUE_LIMIT, WORK_TEXT_LIMIT } from '../../../shared/contracts/work-state.js';
import { backgroundInsertion } from './prompt-edits.js';
import { backgroundError } from '../../../shared/policies/background-request.js';
import { QUEUE_BUSY, RESULT_UNCONFIRMED } from '../../../shared/contracts/errors.js';
import { compactionText } from '../../../shared/policies/compaction.js';
import { createComposerHistory } from './history-controller.js';
import { closeSmoothly } from './prompt-layout.js';
import { createQueueEdits } from './queue-edits.js';
import { createQueueHandoff } from './queue-handoff.js';
import { createQueueView } from './queue-view.js';
import { createStagingQueue } from './staging-queue.js';
import { createQueueClient } from '../../core/queue-client.js';
import { restoreRunningTask } from '../../core/session-activity.js';
import { runPrompt } from './prompt-request.js';
import { runCompaction } from './compaction.js';
import { sessionCreationSettings } from '../../../shared/policies/settings.js';
import { createChatStorage } from './chat-storage.js';
import { captureUserInput } from './user-input.js';
import { hasPendingAttachments, resolvePendingAttachments, stripPendingTokens } from './pending-attachments.js';
import { $, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';

export function insertBackgroundTask() {
  const input = $('#prompt-input');
  if (input.disabled || input.composing) return;
  const text = input.value;
  const focused = document.activeElement === input;
  const start = focused ? input.selectionStart : text.length;
  const end = focused ? input.selectionEnd : text.length;
  const insertion = backgroundInsertion(text, start, end);
  if (!insertion) return toast('请在已有后台任务之外添加');
  input.focus();
  input.setRangeText(insertion.text, start, end);
  if (insertion.caret !== undefined) input.setSelectionRange(insertion.caret);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

// Sending prompts: compaction requests, the per-session queue, session creation on first send, and draft/work persistence.
export function createPrompting({ transcript, clearConversation, isClearing, annotations, state, selected, activityFor, resources, composerDefaults, acceptInit, acceptSession, cancelReply, changeModel, openModels, refreshCredits, history, replaceHistory, currentHistoryVersion, sessionLoads, renderMessages, renderUsage, renderSaveStatus, renderCancelReply, applyPendingModelOptions, ensureConnected, focusPromptInput, applyCreatedSession, renderSessions, conversationScope, sessionTools }) {
  async function compactSession(clearInput = false) {
    if (state.busy) return toast('请等待当前回复完成');
    const item = selected();
    if (!item?.sessionId || item.status !== 'running') return;
    if (clearInput) $('#prompt-input').value = ''; saveDraft();
    state.busy = true; state.compacting = true;
    const current = conversationScope.capture();
    const originalSession = item.sessionId, key = queueKey(), activity = activityFor(key);
    state.compactStartedAt = Date.now();
    renderUsage(); renderMessages();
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
      renderUsage(); renderMessages();
    }
  }
  async function requestCompression() {
    const target = selected(), key = queueKey(), current = conversationScope.capture();
    if (!key) return;
    if (!state.busy && !await applyPendingModelOptions()) return;
    if (!current()) return;
    const entries = activeQueue();
    if (state.busy || state.queueDraining || entries.length) {
      if (entries.length >= QUEUE_LIMIT) return toast('队列已满，请先移除部分消息');
      if (!promptQueues.has(key)) promptQueues.set(key, entries);
      entries.push({ id: crypto.randomUUID(), kind: 'compact', text: '压缩' });
      persistChatWork(key);
      renderQueue();
      if (!await resources.flush(key)) {
        reportQueueAttention(key, '队列尚未保存，请等待保存完成');
        return;
      }
      if (shouldResumeQueue(key)) await queueClient.wake(target, target.sessionId);
      return;
    }
    await compactSession(false);
  }
  $('#context-usage').onclick = requestCompression;
  const stagingQueue = createStagingQueue({
    onChange: key => { if (queueKey() === key) renderQueue(); },
  });
  function queueStagedPrompt(key, target, sent, text, initialText = text) {
    if (!annotations.begin(sent)) return;
    consumeMessage(sent);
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
        restoreDraft(sent.key, body, error.status === 413);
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
      return await runPrompt(item.id, { text: safeText, queued, sessionId, requestId });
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
      if (sent && !queued) consumeMessage(sent);
      if (!queued && !sent) $('#prompt-input').value = '';
      saveDraft();
      state.messages.push(displayed);
      state.busy = true;
      renderMessages();
    }
    if (text === '/help') { if (sent && queued) consumeSnapshot(sent); state.messages.push({ role: 'assistant', text: `快捷命令\n${state.commands.map(c => `${c.name}  ${c.description}`).join('\n')}\n\n其他 / 命令作为文本发送，具体支持由当前 CLI 决定。` }); state.busy = false; renderMessages(); renderQueue(); return 'completed'; }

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
          renderMessages();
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
    renderCancelReply(); renderMessages(); renderQueue(); refreshCredits();
    return cancelled ? 'cancelled' : 'completed';
  }

  function reportPromptFailure(e, sent, queued, activity, current, text) {
    const unconfirmed = e.code === RESULT_UNCONFIRMED;
    if (sent && !queued && unconfirmed) consumeSnapshot(sent);
    if (sent && !queued && !unconfirmed) {
      annotations.restoreSubmission(sent);
      restoreDraft(sent.key, sent.body, e.status === 413);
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
    if (sent.text.length > WORK_TEXT_LIMIT) { toast('正文与批注合计过长，请分批发送；草稿已保留'); return null; }
    return sent;
  }
  // Only a message explicitly submitted here resumes following the conversation.
  // Model commands, retries and background queue handoffs must leave the reader alone.
  function consumeMessage(sent, current = true) {
    consumeSnapshot(sent);
    if (current) transcript.followSend();
  }
  function consumeSnapshot(sent) {
    closeSmoothly($('#prompt-input'), () => {
      annotations.consume(sent);
      consumeDraft(sent.key, sent.body);
    });
  }
  function queueKey() { const item = selected(); return item?.sessionId ? `${item.id}:${item.sessionId}` : null; }
  function activeQueue() { return promptQueues.get(queueKey()) || []; }
  function pendingQueue() { return stagingQueue.list(queueKey()); }
  const queueClient = createQueueClient({
    api, resources, persist: persistChatWork, onSnapshot: acceptQueueSnapshot,
    report: (error, key) => reportQueueAttention(key, error.message),
  });
  const edits = createQueueEdits({ client: queueClient, report: reportQueueAttention, onError: toast });
  const visibleQueue = createQueueHandoff({ rendered: transcript.rendered, onExpire: renderQueue });
  const queueView = createQueueView({
    state, selected, activityFor, activeQueue, pendingQueue, transcript, persistChatWork, ensureSession,
    shownQueue: () => visibleQueue(queueKey(), activeQueue(), resources.get(queueKey())),
    cancelPending: entry => stagingQueue.cancel(queueKey(), entry.id),
    captureView: conversationScope.capture,
    beginEdit: entry => edits.begin(selected(), entry),
  });
  function renderQueue() { queueView.renderQueue(); renderSaveStatus(); }
  $('#queue-resume').onclick = async () => {
    const item = selected(), sid = item?.sessionId;
    if (!sid) return;
    const button = $('#queue-resume');
    button.disabled = true;
    try {
      if (shouldResumeQueue(`${item.id}:${sid}`)) await queueClient.pause(item, sid);
      else await edits.resume(item, sid);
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
      if (sent) consumeMessage(sent, current());
      persistChatWork(key);
      if (onQueued) onQueued();
      else if (queueKey() === key) renderQueue();
      if (!await resources.flush(key)) {
        const error = resources.failure(key);
        if (error?.status === 413) {
          // A definite rejection can be undone. An unknown outcome must retain the same ID.
          const entries = promptQueues.get(key) || [];
          const index = entries.findIndex(entry => entry.id === requestId);
          if (index !== -1) entries.splice(index, 1);
          persistChatWork(key);
          if (!sent) throw error;
          annotations.restoreSubmission(sent);
          restoreDraft(key, sent.body, true);
        }
        reportQueueAttention(key, error?.message || '队列尚未保存，请等待保存完成');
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
        const entry = await history.read(sessionId, () => api(`/api/instances/${item.id}/select-session`, 'POST', { sessionId, connect: true, historyPage: true, historyVersion: currentHistoryVersion() }));
        if (!isCurrent()) return false;
        if (entry.init) acceptInit(entry.init);
        acceptSession(entry.session);
        if (Array.isArray(entry.events)) {
          replaceHistory(entry);
          if (pendingUserMessage) state.messages.push(pendingUserMessage);
          renderMessages();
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
    if (activeQueue().length + pendingQueue().length >= QUEUE_LIMIT) return toast('队列已满，请先移除部分消息');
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
        consumeMessage(sent);
        const optimisticMessage = { role: 'user', text };
        state.messages.push(optimisticMessage);
        activity.busy = true;
        renderMessages();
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
            renderMessages();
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
    edits.discard(profileId, sessionId);
  }
  // A first message keeps its @new key until it is handed to the session created for it.
  const isSubmitting = item => Boolean(item) && [item.sessionId, '@new'].some(session => submitting.has(`${item.id}:${session}`));
  return { isSubmitting, stagedCount: key => stagingQueue.list(key).length, waitForStaged: stagingQueue.wait, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment, queueKey, hasQueued: () => activeQueue().length + pendingQueue().length > 0, renderQueue, ensureSession, acceptQueueSnapshot, reportQueueAttention, drainQueue };
}
