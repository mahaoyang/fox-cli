import { QUEUE_BUSY, RESULT_UNCONFIRMED } from '../../../shared/contracts/errors.js';
import { createComposerHistory } from './history-controller.js';
import { createQueueView } from '../composer/queue-view.js';
import { createStagingQueue } from '../composer/staging-queue.js';
import { createQueueClient } from '../../core/queue-client.js';
import { restoreRunningTask } from '../../modules/session-activity.js';
import { runCompaction } from '../../modules/compaction.js';
import { sessionCreationSettings, sessionImageResize } from '../../../shared/policies/settings.js';
import { agentFeatureMethod } from '../../../shared/policies/agent-features.js';
import { createChatStorage } from '../../modules/chat-storage.js';
import { captureUserInput } from '../../modules/user-input.js';
import { hasPendingAttachments, resolvePendingAttachments, stripPendingTokens } from '../../modules/pending-attachments.js';
import { $, toast } from '../../modules/ui.js';
import { api } from '../../modules/api.js';

// Sending prompts: compaction requests, the per-session queue, steering, session creation on first send, and draft/work persistence.
export function createPrompting({ annotations, state, selected, activityFor, resources, composerDefaults, compression, acceptInit, acceptSession, cancelReply, changeModel, compressionKey, openModels, refreshCredits, replaceHistory, currentHistoryVersion, sessionDialogScope, sessionLoads, renderMessages, renderUsage, renderSaveStatus, renderCancelReply, applyPendingModelOptions, ensureConnected, focusPromptInput, applyCreatedSession, renderSessions, conversationScope, sessionTools }) {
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
      const text = data.status === 'completed' ? '上下文已压缩' : data.status === 'failed' ? `压缩失败${data.error ? `：${typeof data.error === 'string' ? data.error : JSON.stringify(data.error)}` : ''}` : data.status === 'cancelled' ? '压缩已取消' : '压缩结果未确认，未收到完成通知';
      if (!['completed', 'failed', 'cancelled', 'unconfirmed'].includes(data.status)) state.messages.push({ role: 'status', text });
    } catch (e) { if (current()) state.messages.push({ role: 'status', text: `压缩失败：${e.message}` }); }
    finally {
      activity.busy = false; activity.compacting = false; activity.cancelRequested = false; restoreRunningTask(activity);
      if (!current()) return;
      await applyPendingModelOptions();
      if (!current()) return;
      $('#compact-button').textContent = '压缩'; renderUsage(); renderMessages(true);
    }
  }
  async function requestCompression() {
    const key = queueKey(), current = conversationScope.capture();
    if (!key) return;
    if (!state.busy && !await applyPendingModelOptions()) return;
    if (!current()) return;
    const entries = activeQueue(), resume = shouldResumeQueue(key);
    if (state.busy || state.queueDraining || entries.length) {
      if (!promptQueues.has(key)) promptQueues.set(key, entries);
      entries.push({ id: crypto.randomUUID(), kind: 'compact', text: '压缩' });
      renderQueue();
      if (resume) await queueClient.wake(selected(), selected()?.sessionId);
      else void resources.flush();
      return;
    }
    await compactSession(false);
  }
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
      commit: async resolvedText => {
        void promptHistory.record(resolvedText, target);
        await addPromptToQueue(resolvedText, target, { requestId: sent.id });
      },
      onError: error => {
        annotations.restoreSubmission(sent);
        restoreDraft(sent.key, stripPendingTokens(sent.body));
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
    if (text === '/model') { if (!queued) $('#prompt-input').value = ''; saveDraft(); openModels(); return; }
    if (text.startsWith('/model ')) { openModels(); await changeModel(text.slice(7).trim()); if (!current()) return; if (!queued) $('#prompt-input').value = ''; saveDraft(); return; }
    if (text === '/clear') {
      if (!queued) $('#prompt-input').value = '';
      saveDraft(); persistChatWork();
      if (!await resources.flush()) { if (current()) toast('保存中...'); return; }
      if (!current()) return;
      state.busy = true;
      const previousId = item.sessionId, activity = activityFor(), isCurrent = conversationScope.capture();
      try {
        const data = await api(`/api/instances/${item.id}/clear`, 'POST', { sessionId: previousId, trustAllTools: item.conversations?.find(entry => entry.sessionId === previousId)?.trustAllTools !== false });
        item.conversations = (item.conversations || []).filter(entry => entry.sessionId !== previousId);
        const activate = isCurrent();
        applyCreatedSession(item, { ...data, previousSessionId: previousId }, activate);
        if (activate && data.warning) toast(data.warning);
      } catch (e) { if (current()) toast(e); }
      finally { activity.busy = false; if (isCurrent()) { renderCancelReply(); renderQueue(); focusPromptInput(); } }
      return;
    }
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

  const { consumeDraft, restoreDraft, promptQueues, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment } = createChatStorage({
    selected, resources, annotations,
    getQueueEditor: () => queueView.getEditor(),
    clearQueueEditor: () => queueView.clearEditor(),
  });


  function captureSnapshot() {
    const item = selected();
    return annotations.snapshot(`${item?.id}:${item?.sessionId || '@new'}`, $('#prompt-input').value);
  }
  function prepareSnapshot() {
    const sent = captureSnapshot();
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
  const queueView = createQueueView({ state, selected, activityFor, activeQueue, pendingQueue, cancelPending: entry => stagingQueue.cancel(queueKey(), entry.id), saveDraft, persistChatWork, ensureSession, imageResizeEnabled: item => sessionImageResize(item, resources.get(`${item.id}:${item.sessionId}`)), beginEdit: async entry => {
    const item = selected(), sessionId = item.sessionId, editToken = crypto.randomUUID();
    try { await queueClient.pause(item, sessionId, 'editing', entry?.id, editToken); }
    catch (error) { toast(error); return null; }
    return async (failure = null) => {
      const key = `${item.id}:${sessionId}`;
      try {
        if (failure) await queueClient.pause(item, sessionId);
        await queueClient.finishEditing(item, sessionId, editToken);
        if (failure) activityFor(key).queueAttention = `队列编辑未保存：${failure.message}`;
      } catch (error) {
        activityFor(key).queueAttention = error.message;
      }
      if (queueKey() === key) renderQueue();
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
      else await queueClient.resume(item, sid);
    } catch (error) { toast(error); }
    finally { button.disabled = false; }
  };
  function shouldResumeQueue(key) {
    return activityFor(key).queueMayContinue !== false;
  }
  async function addPromptToQueue(text, target = selected(), { resume = true, sent = null, requestId = null } = {}) {
    const sessionId = target?.sessionId;
    const input = $('#prompt-input'), key = sessionId ? `${target.id}:${sessionId}` : null;
    if (!text || !key) return;
    if (text === '/compact' && !requestId && queueKey() === key) { input.value = ''; saveDraft(); void requestCompression(); return; }
    const current = conversationScope.capture();
    try {
      await sessionTools.flushMounts(target.id, sessionId);
    } catch (error) {
      if (requestId) throw error;
      if (current()) toast(error);
      return;
    }
    const activity = activityFor(key), queue = promptQueues.get(key) || [];
    if (sent && !annotations.begin(sent)) return;
    try {
      const id = sent?.id || requestId || crypto.randomUUID();
      if (!queue.some(entry => entry.id === id)) queue.push({ id, text });
      promptQueues.set(key, queue);
      if (!sent && !requestId && queueKey() === key && input.value.trim() === text) { input.value = ''; saveDraft(); }
      persistChatWork(); renderQueue();
      if (sent || requestId) {
        if (!await resources.flush()) {
          activity.queueAttention = sent ? '队列尚未保存，草稿已保留；请等待保存完成' : '队列尚未保存，请等待保存完成';
          if (queueKey() === key) renderQueue();
          return;
        }
        if (sent) consumeSnapshot(sent);
      }
      if (resume && shouldResumeQueue(key)) void queueClient.wake(target, sessionId);
      else void resources.flush();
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
  async function enqueuePrompt() {
    const initial = captureSnapshot(), item = selected();
    if (!initial.text) return;
    if (item?.sessionId && (hasPendingAttachments(initial.text) || stagingQueue.has(initial.key))) {
      const sent = prepareSnapshot();
      if (sent) queueStagedPrompt(initial.key, { ...item }, sent, sent.text);
      return;
    }
    if (!await ensureSession(item)) return;
    const sent = prepareSnapshot();
    if (!sent?.text) return;
    const text = sent.text, target = { ...selected() }, key = queueKey();
    if (hasPendingAttachments(initial.text) || hasPendingAttachments(text) || stagingQueue.has(key)) {
      queueStagedPrompt(key, target, sent, text, initial.text);
      return;
    }
    void promptHistory.record(text);
    await addPromptToQueue(text, target, { sent });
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
    const result = data.workState?.lastQueueResult || data.result;
    if (result?.status === 'unconfirmed') activity.queueAttention = result.error || '队列任务结果待核实';
    else if (data.enabled) activity.queueAttention = '';
    activity.queueMayContinue = data.enabled;
    activity.queuePauseReason = data.pauseReason || null;
    activity.queueDraining = data.draining;
    if (queueKey() === key) { syncDraft(); renderQueue(); renderUsage(); }
  }
  async function drainQueue() {
    if (!state.queueMayContinue || !activeQueue().length) return;
    return queueClient.wake(selected(), selected()?.sessionId);
  }
  const steeringRequests = new Map();
  async function steerPrompt() {
    const sent = prepareSnapshot(), item = selected();
    if (!sent) return;
    const text = sent.text;
    if (!text || !item?.sessionId) return;
    const sessionKey = `${item.id}:${item.sessionId}`;
    if (hasPendingAttachments(text) || stagingQueue.has(sessionKey)) {
      const target = { ...item, sessionId: item.sessionId };
      queueStagedPrompt(sessionKey, target, sent, text);
      return;
    }
    void promptHistory.record(text);
    if (!state.replyPending || state.cancelRequested || state.compacting || text.startsWith('/')) return addPromptToQueue(text, selected(), { sent });
    const sessionId = item.sessionId, key = `${item.id}:${sessionId}`;
    if (steeringRequests.has(key)) {
      if (steeringRequests.get(key) !== text) addPromptToQueue(text, selected(), { sent });
      return;
    }
    if (!agentFeatureMethod(state.initialized, 'steer', item.provider)) return addPromptToQueue(text, selected(), { sent });
    const activity = activityFor(key);
    if (!annotations.begin(sent)) return;
    steeringRequests.set(key, text);
    try {
      await api(`/api/instances/${item.id}/steer`, 'POST', { text, sessionId });
      // Acknowledgement only means accepted; the CLI decides when to consume it.
      // Never clear another session's draft after a delayed acknowledgement.
      consumeSnapshot(sent);
    } catch (error) {
      if (error.code === 'steer_rejected') {
        annotations.end(sent);
        // The target is captured before awaiting: fallback never moves a
        // message into the conversation selected while the CLI was replying.
        addPromptToQueue(text, { ...item, sessionId }, { sent, resume: shouldResumeQueue(key) });
      } else toast(error);
    } finally { annotations.end(sent); steeringRequests.delete(key); }
  }
  const submitting = new Set();
  async function sendPrompt() {
    const initial = captureSnapshot();
    if (submitting.has(initial.key) || !initial.text) return;
    submitting.add(initial.key);
    try {
      const item = selected();
      const waitingForAttachments = hasPendingAttachments(initial.text);
      if (item?.sessionId && initial.text !== '/compact' && (waitingForAttachments || stagingQueue.has(initial.key))) {
        const sent = prepareSnapshot();
        if (sent) queueStagedPrompt(initial.key, { ...item }, sent, sent.text);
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
        const sent = prepareSnapshot();
        if (!sent) return;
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
      const sent = prepareSnapshot();
      if (!sent?.text) return;
      const text = sent.text;
      if (text === '/compact') { $('#prompt-input').value = ''; saveDraft(); await requestCompression(); return; }
      const key = queueKey();
      if (hasPendingAttachments(text) || stagingQueue.has(key) || waitingForAttachments) {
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
    input.value = text; input.setSelectionRange(text.length, text.length); saveDraft();
  } });
  $('#prompt-input').addEventListener('keydown', e => {
    if (promptHistory.handle(e)) return;
    if (e.isComposing) return;
    if (e.key === 'Escape' && (state.replyPending || state.compacting || state.busy)) { e.preventDefault(); e.stopPropagation(); cancelReply(); return; }
    if (e.key === 'Tab' && !e.shiftKey && captureSnapshot().text) { e.preventDefault(); enqueuePrompt(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (e.currentTarget.value.trim() === '/compact') sendPrompt(); else if (state.replyPending) steerPrompt(); else sendPrompt();
    }
  });
  $('#cancel-reply').onclick = cancelReply;
  // The contenteditable grows intrinsically; CSS caps its height and enables scrolling.
  $('#prompt-input').addEventListener('input', () => { saveDraft(); });
  $('#session-tab-new').onclick = async () => {
    sessionDialogScope.invalidate();
    const item = selected(), isCurrent = conversationScope.capture(), dialogCurrent = sessionDialogScope.capture();
    try { await composerDefaults.refresh(item); } catch (error) { if (isCurrent() && dialogCurrent()) toast(error, { prefix: '默认值读取失败：', suffix: '' }); return; }
    if (!item || !isCurrent() || !dialogCurrent()) return;
    $('#session-resize').checked = selected().settings.autoResize !== false; $('#session-auto').checked = selected().settings.autoCompact; $('#session-threshold').value = selected().settings.threshold;
    $('#session-cwd').value = ''; $('#session-trust-tools').checked = selected().settings.trustAllTools; $('#session-error').classList.add('hidden');
    $('#session-modal').classList.remove('hidden'); $('#session-cwd').focus();
  };
  $('#session-close').onclick = $('#session-cancel').onclick = () => { sessionDialogScope.invalidate(); $('#session-modal').classList.add('hidden'); };
  function pauseQueue(item, sessionId) { return queueClient.pause(item, sessionId); }
  return { pauseQueue, executePrompt, saveDraft, syncDraft, persistChatWork, clearChatWork, migrateNewDraft, carryNewDraft, insertAttachment, replaceAttachment, queueKey, hasQueued: () => activeQueue().length + pendingQueue().length > 0, renderQueue, ensureSession, acceptQueueSnapshot, drainQueue };
}
