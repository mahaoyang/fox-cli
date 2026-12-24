import { createEmptyChat } from './empty-chat.js';
import { createBackgroundTasksView } from './background-tasks.js';
import { transcriptKey } from './transcript-key.js';
import { createReplyActivity } from './reply-activity.js';
import { createTranscriptWindow, transcriptView } from './transcript-window.js';
import { clearTranscript, createTranscriptRenderer, placeLiveRow } from './transcript-renderer.js';
import { createTranscriptViewport } from './transcript-viewport.js';
import { $ } from '../../ui/dom.js';

// Own transcript rendering and scroll-window behavior; message data stays in the app state.
export function createConversationView({ onModelLock, insertBackgroundTask, syncConversationExtensions, renderSessionUsage, hasEarlierHistory = () => false, switchDirection = () => 0, loadEarlierHistory, quiet = () => false, state, selected, renderQueue, isCompacting, compactElapsed, aiMarker, esc }) {
  const renderBackgroundTasks = createBackgroundTasksView(onModelLock, insertBackgroundTask);
  const transcriptWindow = createTranscriptWindow();
  const box = $('#messages');
  const currentView = () => transcriptView(box.clientHeight, box.clientWidth, quiet());
  let replayingHistory = false;
  let loadingEarlier = null, historyRequest = null, owner, source;
  let messageRenderFrame, earlierTimer;
  const renderActivity = createReplyActivity({ box, aiMarker, esc, compactElapsed, scheduleMessageRender });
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
  const viewport = createTranscriptViewport(box, {
    // A first message only gives the open draft its session, so nothing is switched.
    switchDirection: (from, to) => from === `${selected()?.id}:@new` ? null : switchDirection(from, to),
    onPositionChange: ({ atBottom }) => syncScrollToBottom(atBottom),
  });
  scrollToBottomButton?.addEventListener('click', () => viewport.scrollToBottom());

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
    if (earlier || restoring) box.setAttribute('aria-busy', 'true');
    else box.removeAttribute('aria-busy');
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
      box.dataset.historyStart = '0';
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
    syncSource();
    const local = Number(box.dataset.historyStart);
    if (viewport.returning || loadingEarlier || box.scrollTop > Math.max(240, box.clientHeight / 2) || (!local && !hasEarlierHistory())) return;
    const request = { owner: currentOwner(), messages: state.messages };
    loadingEarlier = request; updateLoading();
    requestAnimationFrame(() => setTimeout(async () => {
      if (loadingEarlier !== request) return;
      try {
        if (currentOwner() !== request.owner || state.messages !== request.messages) return;
        if (local) transcriptWindow.more(request.messages, currentView());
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
  box.addEventListener('scroll', () => loadEarlier(), { passive: true });

  // Reuse the scroll buffer before the first paint of a denser mode. Rapid
  // clicks share this read and the latest choice determines when to stop.
  async function changeQuietMode() {
    if (loadingEarlier?.modeChange) return;
    if (loadingEarlier || !hasEarlierHistory() || currentView().coversView(state.messages)) {
      renderMessages();
      return;
    }
    const request = { owner: currentOwner(), messages: state.messages, modeChange: true };
    loadingEarlier = request;
    const deadline = new Promise(resolve => setTimeout(() => resolve(false), 120));
    try {
      for (let i = 0; i < 8 && hasEarlierHistory(); i++) {
        if (!await loadEarlierHistory(deadline) || loadingEarlier !== request) break;
        request.messages = state.messages;
        if (currentView().coversView(state.messages)) break;
      }
    } catch (error) {
      console.warn('切换步骤模式时补载历史失败', error);
    } finally {
      if (loadingEarlier === request) {
        loadingEarlier = null;
        renderMessages();
      }
    }
  }

  function scheduleEarlier() {
    if (!Number(box.dataset.historyStart) && !hasEarlierHistory()) {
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
      renderMessages();
    });
  }

  function renderMessages() {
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
    const hadMessages = rendered.length > 0;
    rendered = { messages: state.messages, length: state.messages.length };
    renderQueue();
    renderBackgroundTasks(selected(), state.backgroundLifecycleRevision);
    const key = currentOwner();
    if (syncConversationExtensions) {
      const syncPanels = () => {
        clearTimeout(panelSyncTimer);
        panelSyncTimer = null;
        if (key !== currentOwner()) return;
        panelOwner = key;
        lastPanelSyncAt = Date.now();
        try { syncConversationExtensions(key, state.messages); }
        catch (error) { console.error('同步会话扩展失败', error); }
      };
      if (panelOwner !== key || !state.busy || Date.now() - lastPanelSyncAt >= 250) syncPanels();
      else if (!panelSyncTimer) panelSyncTimer = setTimeout(syncPanels, 250);
    }
    const item = selected();
    renderSessionUsage?.(item, state.messages);

    const view = currentView();
    const historyStart = transcriptWindow.range(state.messages, view, key, position?.bottom ? undefined : position?.key);
    box.dataset.historyStart = historyStart;
    const pending = renderActivity({ messages: state.messages, busy: state.busy, owner: key, turn: sent, compacting: state.busy && isCompacting() });
    if (!state.messages.length) {
      // Release detached rows, step groups and typing ranges even if no other session opens.
      if (hadMessages) updateTranscript(box, state.messages, 0, { owner: key });
      if (historyRequest?.owner === key) clearTranscript(box);
      else {
        const mode = item?.sessionId ? 'session' : item ? 'start' : 'setup';
        if (box.querySelector('.empty-chat')?.dataset.mode !== mode) {
          clearTranscript(box);
          box.prepend(createEmptyChat(mode));
        }
      }
      viewport.end();
      scheduleEarlier();
      return;
    }
    updateTranscript(box, state.messages, historyStart, {
      busy: state.busy, owner: key, profileId: item?.id, sessionId: item?.sessionId, quiet: view.quiet, pending,
    });
    viewport.end();
    scheduleEarlier();
  }

  const updateTranscript = createTranscriptRenderer();
  return {
    renderMessages,
    changeQuietMode,
    queueTranscript: {
      followSend: () => viewport.scrollToBottom({ smooth: true }),
      beforeChange: () => viewport.glide(),
      placeLiveRow: () => placeLiveRow(box),
      rendered: () => rendered,
    },
    scheduleMessageRender,
    replayHistory,
    showHistoryLoading,
    // How much history the current mode needs, and whether the reader left the bottom.
    historyView() {
      const { filled, coversView } = currentView();
      return { filled, coversView, reading: viewport.position?.bottom === false };
    },
    get isReplayingHistory() { return replayingHistory; },
  };
}
