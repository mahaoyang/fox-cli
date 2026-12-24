import { createBackgroundTasksView } from './background-tasks.js';
import { transcriptKey } from './transcript-key.js';
import { createTokenTicker } from './token-ticker.js';
import { createTranscriptWindow } from './transcript-window.js';
import { clearTranscript, createTranscriptRenderer, placeLiveRow } from './transcript-renderer.js';
import { createTranscriptViewport } from './transcript-viewport.js';
import { $ } from '../../ui/dom.js';

// Own transcript rendering and scroll-window behavior; message data stays in the app state.
export function createConversationView({ onModelLock, insertBackgroundTask, syncConversationExtensions, renderSessionUsage, hasEarlierHistory = () => false, loadEarlierHistory, quiet = () => false, state, selected, renderQueue, isCompacting, compactElapsed, aiMarker, icon, esc }) {
  const renderBackgroundTasks = createBackgroundTasksView(onModelLock, insertBackgroundTask);
  const transcriptWindow = createTranscriptWindow();
  let replayingHistory = false;
  let loadingEarlier = null, historyRequest = null, owner, source;
  let messageRenderFrame, earlierTimer;
  let liveStartedAt = 0, liveTimer = null, liveOwner = null;
  let tokenTimer = null;
  const ticker = createTokenTicker();
  let lastSent, rendered = { messages: [], length: 0 };
  let panelOwner, lastPanelSyncAt = 0, panelSyncTimer = null;
  const scrollToBottomButton = $('#scroll-to-bottom');
  function syncScrollToBottom(atBottom) {
    if (!scrollToBottomButton) return;
    const visible = !atBottom;
    scrollToBottomButton.classList.toggle('is-visible', visible);
    scrollToBottomButton.setAttribute('aria-hidden', String(!visible));
    scrollToBottomButton.tabIndex = visible ? 0 : -1;
  }
  const viewport = createTranscriptViewport($('#messages'), {
    onPositionChange: ({ atBottom }) => syncScrollToBottom(atBottom),
  });
  scrollToBottomButton?.addEventListener('click', () => viewport.scrollToBottom());

  function formatElapsed(ms) {
    const sec = Math.max(1, Math.floor(ms / 1000));
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60), rem = sec % 60;
    return `${min}m ${rem}s`;
  }
  function estimateTokens(text = '') {
    if (!text) return 0;
    const cjk = (text.match(/[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/g) || []).length;
    return Math.max(1, Math.round(cjk * 0.65 + (text.length - cjk) * 0.25));
  }
  function currentTurnTokens(messages) {
    let total = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'user') return { turn: m, tokens: m.liveTokens ?? total };
      if (m.historyOnly) continue;
      if (m.role === 'assistant' || m.role === 'thought') {
        total += Number.isFinite(m.outputTokens) && m.outputTokens > 0 ? m.outputTokens : estimateTokens(m.text);
      }
      // Tool arguments are model output too; ACP agents report them only on the tool card.
      if (m.role === 'tool') total += estimateTokens(m.input);
    }
    return { tokens: total };
  }
  function syncLiveTimer(active) {
    if (!active) {
      if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
      liveStartedAt = 0; liveOwner = null;
      clearInterval(tokenTimer); tokenTimer = null; ticker.reset();
      return;
    }
    const key = currentOwner();
    if (liveOwner !== key || !liveStartedAt) { liveOwner = key; liveStartedAt = Date.now(); ticker.reset(); }
    tokenTimer ||= setInterval(() => {
      const el = document.querySelector('#live-tokens');
      if (el && state.busy) el.textContent = ticker.tick();
    }, 100);
    if (liveTimer) return;
    liveTimer = setInterval(() => {
      const el = document.querySelector('#live-elapsed');
      if (!el || !state.busy) {
        if (!state.busy) syncLiveTimer(false);
        return;
      }
      const elapsed = Date.now() - liveStartedAt;
      el.textContent = elapsed >= 2000 ? ` · ${formatElapsed(elapsed)}` : '';
    }, 1000);
  }

  const historyLoading = document.createElement('div');
  historyLoading.className = 'history-loading hidden';
  historyLoading.setAttribute('role', 'status');
  historyLoading.innerHTML = `${aiMarker('waiting')}<span></span>`;
  $('.chat-transcript').append(historyLoading);

  function replayHistory(events, handleUpdate, { start, prepend = false } = {}) {
    const previous = state.messages;
    if (prepend) state.messages = [];
    replayingHistory = true;
    try {
      for (const [index, event] of (events || []).entries()) {
        const length = state.messages.length;
        handleUpdate(prepend ? { ...event, earlierPage: true } : event);
        if (start != null) {
          for (let i = length; i < state.messages.length; i++) state.messages[i].historyKey = `${start + index}:${i - length}`;
        }
      }
      if (prepend) {
        const older = state.messages;
        const left = older.at(-1), right = previous[0];
        if (left && right && !left.final && ['assistant', 'thought'].includes(left.role)
          && left.role === right.role && left.historyOrigin === right.historyOrigin
          && left.messageId === right.messageId && !right.replacedText) {
          right.text = left.text + right.text;
          older.pop();
        }
        const oldTools = new Map(older.filter(message => message.toolCallId != null).map(message => [transcriptKey(message, 0), message]));
        const newer = oldTools.size ? previous.filter(message => {
          if (message.toolCallId == null) return true;
          const tool = oldTools.get(transcriptKey(message, 0));
          if (!tool) return true;
          const anchor = tool.historyKey;
          Object.assign(tool, message, { historyKey: anchor });
          return false;
        }) : previous;
        state.messages = older.concat(newer);
      }
    } catch (error) {
      if (prepend) state.messages = previous;
      throw error;
    } finally { replayingHistory = false; }
  }

  const currentOwner = () => `${selected()?.id}:${selected()?.sessionId || '@new'}`;
  let loadingTimer;
  function updateLoading() {
    const earlier = loadingEarlier?.owner === currentOwner() && loadingEarlier.messages === state.messages;
    const restoring = historyRequest?.owner === currentOwner();
    if (earlier || restoring) $('#messages').setAttribute('aria-busy', 'true');
    else $('#messages').removeAttribute('aria-busy');
    if (!earlier && !restoring) {
      clearTimeout(loadingTimer); loadingTimer = null;
      historyLoading.classList.add('hidden');
      return;
    }
    historyLoading.querySelector('span').textContent = earlier ? '加载更早消息…' : '加载会话消息…';
    // Most loads finish within a frame or two; showing the badge for them only makes it flash.
    if (!historyLoading.classList.contains('hidden') || loadingTimer) return;
    loadingTimer = setTimeout(() => { loadingTimer = null; historyLoading.classList.remove('hidden'); }, 300);
  }
  function syncSource() {
    const key = currentOwner();
    if (owner !== key) {
      owner = key; historyRequest = null; loadingEarlier = null;
      clearTimeout(earlierTimer); earlierTimer = null;
    }
    if (source !== state.messages) {
      source = state.messages;
      $('#messages').dataset.historyStart = '0';
    }
    updateLoading();
  }
  function showHistoryLoading() {
    syncSource();
    const request = { owner: currentOwner() };
    historyRequest = request; updateLoading();
    return ({ renderEmpty = true } = {}) => {
      if (historyRequest !== request) return;
      historyRequest = null; updateLoading();
      if (renderEmpty && !state.messages.length && owner === currentOwner()) renderMessages();
    };
  }
  // Load one more window only while the user is near the top; never page through the whole history unprompted.
  function loadEarlier() {
    const box = $('#messages');
    syncSource();
    const local = Number(box.dataset.historyStart);
    if (loadingEarlier || box.scrollTop > Math.max(240, box.clientHeight / 2) || (!local && !hasEarlierHistory())) return;
    const request = { owner: currentOwner(), messages: state.messages };
    loadingEarlier = request; updateLoading();
    requestAnimationFrame(() => setTimeout(async () => {
      if (loadingEarlier !== request) return;
      try {
        if (currentOwner() !== request.owner || state.messages !== request.messages) return;
        if (local) transcriptWindow.more(request.messages, box.clientHeight, box.clientWidth);
        else if (!await loadEarlierHistory?.()) return;
        if (loadingEarlier !== request || currentOwner() !== request.owner) return;
        request.messages = state.messages;
        renderMessages();
      } catch {
        // Scrolling again retries a failed page without changing the transcript.
      } finally {
        if (loadingEarlier === request) { loadingEarlier = null; updateLoading(); }
      }
    }, 0));
  }
  $('#messages').addEventListener('scroll', () => loadEarlier(), { passive: true });

  function scheduleEarlier() {
    if (!Number($('#messages').dataset.historyStart) && !hasEarlierHistory()) {
      clearTimeout(earlierTimer); earlierTimer = null;
      return;
    }
    // Re-check after layout settles: fills a viewport that is still too short, but stops once it is scrollable.
    if (earlierTimer) return;
    earlierTimer = setTimeout(() => {
      earlierTimer = null;
      loadEarlier();
    }, 80);
  }

  function scheduleMessageRender() {
    if (replayingHistory || messageRenderFrame) return;
    messageRenderFrame = requestAnimationFrame(() => {
      messageRenderFrame = null;
      renderMessages(true);
    });
  }

  function renderMessages(scroll = false) {
    if (replayingHistory) return;
    if (messageRenderFrame) {
      cancelAnimationFrame(messageRenderFrame);
      messageRenderFrame = null;
    }
    const position = viewport.begin(currentOwner());
    syncSource();
    const sent = state.messages.findLast(message => message.role === 'user');
    if (sent !== lastSent && lastSent && state.messages.includes(lastSent)) viewport.glide();
    lastSent = sent;
    rendered = { messages: state.messages, length: state.messages.length };
    renderQueue();
    renderBackgroundTasks(selected(), state.backgroundLifecycleRevision);
    const key = currentOwner();
    if (syncConversationExtensions) {
      const syncPanels = () => {
        panelOwner = key;
        lastPanelSyncAt = Date.now();
        if (panelSyncTimer) { clearTimeout(panelSyncTimer); panelSyncTimer = null; }
        syncConversationExtensions(key, state.messages);
      };
      if (panelOwner !== key || !state.busy || Date.now() - lastPanelSyncAt >= 250) syncPanels();
      else if (!panelSyncTimer) panelSyncTimer = setTimeout(syncPanels, 250);
    }
    const item = selected();
    renderSessionUsage?.(item, state.messages);

    const box = $('#messages');
    const historyStart = transcriptWindow.range(state.messages, box.clientHeight, box.clientWidth, currentOwner(), position?.key);
    box.dataset.historyStart = historyStart;
    if (!state.messages.length) {
      if (historyRequest?.owner === currentOwner()) clearTranscript(box);
      else {
        const hint = item ? '输入消息开始对话' : '新建会话开始';
        if (box.querySelector('.empty-chat > b')?.textContent !== hint) {
          clearTranscript(box);
          box.insertAdjacentHTML('afterbegin', `<div class="empty-chat"><div class="empty-spark">${icon('sparkles')}</div><b>${hint}</b></div>`);
        }
      }
      syncLiveTimer(false);
      viewport.end();
      scheduleEarlier();
      return;
    }
    const last = state.messages.at(-1);
    const pending = state.busy && (last?.role !== 'assistant' || last.final);
    const receiving = state.busy && !last?.final && ['assistant', 'thought'].includes(last?.role);
    const runningTool = state.busy && last?.role === 'tool' && (last.status === 'pending' || last.status === 'in_progress');
    const compacting = isCompacting();
    syncLiveTimer(state.busy && !compacting);
    const elapsedMs = liveStartedAt ? Date.now() - liveStartedAt : 0;
    const elapsedText = elapsedMs >= 2000 ? ` · ${formatElapsed(elapsedMs)}` : '';
    const receivingText = receiving ? (last.text || '').trimEnd() : '';
    const latestLine = receivingText.slice(receivingText.lastIndexOf('\n') + 1).trim();
    // Only the visible suffix needs Unicode iteration, even for a very long line.
    const tail = Array.from(latestLine.slice(-362));
    const toolLabel = runningTool ? String(last.title || '工具调用').replace(/\s+/g, ' ').trim() : '';
    const toolSummary = toolLabel.length > 80 ? `${toolLabel.slice(0, 79)}…` : toolLabel;
    const status = compacting ? 'compacting' : receiving ? 'receiving' : runningTool ? 'tool' : 'waiting';
    const label = status === 'compacting'
      ? '正在压缩上下文'
      : status === 'receiving'
        ? (last.role === 'thought' ? '思考中' : '正在回复')
        : status === 'tool' ? '正在执行' : '等待响应';
    const detail = status === 'compacting'
      ? `<span id="compact-elapsed">${compactElapsed()}</span>`
      : status === 'tool'
        ? esc(toolSummary)
        : status === 'receiving'
          ? esc(tail.length > 180 ? '…' + tail.slice(-180).join('') : latestLine)
          : '';
    const elapsedBadge = status === 'compacting' ? '' : `<span id="live-elapsed">${elapsedText}</span>`;
    const { tokens, turn } = state.busy ? currentTurnTokens(state.messages) : { tokens: 0 };
    ticker.aim(tokens, turn);
    const tokensBadge = `<span id="live-tokens">${ticker.text()}</span>`;
    const activity = `<div class="message assistant receiving-preview" data-live-status="${status}" role="status" aria-live="off" aria-label="${label}">${aiMarker('activity')}<div class="reply-activity"><span class="reply-activity-label">${label}${elapsedBadge}${tokensBadge}</span><span class="receiving-text" dir="auto"><span class="reply-tail">${detail}</span></span></div></div>`;
    updateTranscript(box, state.messages, historyStart, {
      busy: state.busy, owner: currentOwner(), profileId: selected()?.id, sessionId: selected()?.sessionId, quiet: quiet(),
      pending: receiving || pending ? activity : '',
    });
    viewport.end();
    scheduleEarlier();
  }

  const updateTranscript = createTranscriptRenderer();
  return {
    renderMessages,
    queueTranscript: {
      beforeChange: () => viewport.glide(),
      placeLiveRow: () => placeLiveRow($('#messages')),
      rendered: () => rendered,
    },
    scheduleMessageRender,
    replayHistory,
    showHistoryLoading,
    get isReplayingHistory() { return replayingHistory; },
  };
}
