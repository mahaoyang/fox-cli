import { createTranscriptWindow } from './transcript-window.js';
import { createTranscriptRenderer } from './transcript-renderer.js';
import { $ } from './ui.js';

// Own transcript rendering and scroll-window behavior; message data stays in the app state.
export function createConversationView({ state, selected, renderQueue, isCompacting, compactElapsed, aiMarker, icon, esc }) {
  const transcriptWindow = createTranscriptWindow();
  let replayingHistory = false;
  let replayScrollToBottom = false;
  let loadingEarlier = false;
  let messageRenderFrame;

  const historyLoading = document.createElement('div');
  historyLoading.className = 'history-loading hidden';
  historyLoading.setAttribute('role', 'status');
  historyLoading.innerHTML = `${aiMarker('waiting')}<span>加载更早消息…</span>`;
  $('.chat-transcript').append(historyLoading);

  function replayHistory(events, handleUpdate) {
    replayingHistory = true;
    try { for (const event of events || []) handleUpdate(event); }
    finally { replayingHistory = false; }
    replayScrollToBottom = true;
    renderMessages(true);
    replayScrollToBottom = false;
  }

  function loadEarlier() {
    const box = $('#messages');
    if (loadingEarlier || box.scrollTop > Math.max(240, box.clientHeight / 2) || !Number(box.dataset.historyStart)) return;
    loadingEarlier = true;
    const messages = state.messages;
    historyLoading.classList.remove('hidden');
    box.setAttribute('aria-busy', 'true');
    requestAnimationFrame(() => setTimeout(() => {
      try {
        if (state.messages !== messages) return;
        const anchor = [...box.children].find(node => node.getBoundingClientRect().bottom > box.getBoundingClientRect().top);
        const anchorTop = anchor?.getBoundingClientRect().top;
        const height = box.scrollHeight, top = box.scrollTop;
        transcriptWindow.more(messages, box.clientHeight, box.clientWidth);
        renderMessages();
        box.scrollTop = anchor?.isConnected
          ? top + anchor.getBoundingClientRect().top - anchorTop
          : top + box.scrollHeight - height;
      } finally {
        loadingEarlier = false;
        historyLoading.classList.add('hidden');
        box.removeAttribute('aria-busy');
        if (state.messages === messages) requestAnimationFrame(loadEarlier);
      }
    }, 0));
  }
  $('#messages').addEventListener('scroll', loadEarlier, { passive: true });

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
    renderQueue();
    const item = selected();
    const sessionCredits = $('#session-credits');
    const showCredits = item?.provider === 'kiro' && !!item.sessionId;
    sessionCredits.classList.toggle('hidden', !showCredits);
    if (showCredits) {
      const total = state.messages.reduce((sum, message) => sum + (message.role === 'assistant' && Number.isFinite(message.credits) ? message.credits : 0), 0);
      sessionCredits.textContent = `已用 ${total.toFixed(2)} 积分`;
      sessionCredits.title = '当前会话累计积分，以 CLI 已上报的用量为准';
    }

    const box = $('#messages');
    if (!state.messages.length) {
      box.innerHTML = `<div class="empty-chat"><div class="empty-spark">${icon('sparkles')}</div><b>输入消息开始对话</b></div>`;
      return;
    }
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 90;
    const historyStart = transcriptWindow.range(state.messages, box.clientHeight, box.clientWidth);
    box.dataset.historyStart = historyStart;
    const last = state.messages.at(-1);
    const pending = state.busy && (last?.role !== 'assistant' || last.final);
    const receiving = state.busy && !last?.final && ['assistant', 'thought'].includes(last?.role);
    const receivingText = receiving ? (last.text || '').trimEnd() : '';
    const latestLine = receivingText.slice(receivingText.lastIndexOf('\n') + 1).trim();
    // Only the visible suffix needs Unicode iteration, even for a very long line.
    const tail = Array.from(latestLine.slice(-362));
    const status = isCompacting() ? 'compacting' : receiving ? 'receiving' : 'waiting';
    const label = status === 'compacting' ? '正在压缩上下文' : status === 'receiving' ? (last.role === 'thought' ? '思考中' : '正在回复') : '思考中';
    const detail = status === 'compacting' ? `<span id="compact-elapsed">${compactElapsed()}</span>` : esc(tail.length > 180 ? '…' + tail.slice(-180).join('') : latestLine);
    const activity = `<div class="message assistant receiving-preview" data-live-status="${status}" role="status" aria-live="off" aria-label="${label}">${aiMarker('activity')}<div class="reply-activity"><span class="reply-activity-label">${label}</span><span class="receiving-text" dir="auto"><span class="reply-tail">${detail}</span></span></div></div>`;
    updateTranscript(box, state.messages, historyStart, {
      busy: state.busy,
      pending: receiving || pending ? activity : '',
    });
    if (scroll && (atBottom || replayScrollToBottom)) box.scrollTop = box.scrollHeight;
  }

  const updateTranscript = createTranscriptRenderer();
  return {
    renderMessages,
    scheduleMessageRender,
    replayHistory,
    showHistoryLoading: () => historyLoading.classList.remove('hidden'),
    hideHistoryLoadingIfIdle: () => { if (!loadingEarlier) historyLoading.classList.add('hidden'); },
    get isReplayingHistory() { return replayingHistory; },
  };
}
