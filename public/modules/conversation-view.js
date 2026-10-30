import { createTranscriptWindow } from './transcript-window.js';
import { createTranscriptRenderer } from './transcript-renderer.js';
import { createTranscriptViewport } from './transcript-viewport.js';
import { $ } from './ui.js';

// Own transcript rendering and scroll-window behavior; message data stays in the app state.
export function createConversationView({ state, selected, renderQueue, isCompacting, compactElapsed, aiMarker, icon, esc }) {
  const transcriptWindow = createTranscriptWindow();
  let replayingHistory = false;
  let loadingEarlier = null, historyRequest = null, owner, source;
  let messageRenderFrame, earlierTimer;
  const viewport = createTranscriptViewport($('#messages'));

  const historyLoading = document.createElement('div');
  historyLoading.className = 'history-loading hidden';
  historyLoading.setAttribute('role', 'status');
  historyLoading.innerHTML = `${aiMarker('waiting')}<span></span>`;
  $('.chat-transcript').append(historyLoading);

  function replayHistory(events, handleUpdate) {
    replayingHistory = true;
    try { for (const event of events || []) handleUpdate(event); }
    finally { replayingHistory = false; }
    renderMessages(true);
  }

  const currentOwner = () => `${selected()?.id}:${selected()?.sessionId}`;
  let loadingTimer;
  function updateLoading() {
    const earlier = loadingEarlier?.owner === currentOwner() && loadingEarlier.messages === state.messages;
    const restoring = historyRequest?.owner === currentOwner();
    if (earlier) $('#messages').setAttribute('aria-busy', 'true');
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
      source = state.messages; loadingEarlier = null;
      $('#messages').dataset.historyStart = '0';
    }
    updateLoading();
  }
  function showHistoryLoading() {
    syncSource();
    const request = { owner: currentOwner() };
    historyRequest = request; updateLoading();
    return () => {
      if (historyRequest !== request) return;
      historyRequest = null; updateLoading();
    };
  }
  // Load one more window only while the user is near the top; never page through the whole history unprompted.
  function loadEarlier() {
    const box = $('#messages');
    syncSource();
    if (loadingEarlier || !state.messages.length || box.scrollTop > Math.max(240, box.clientHeight / 2) || !Number(box.dataset.historyStart)) return;
    const request = { owner: currentOwner(), messages: state.messages };
    loadingEarlier = request; updateLoading();
    requestAnimationFrame(() => setTimeout(() => {
      if (loadingEarlier !== request) return;
      try {
        if (currentOwner() !== request.owner || state.messages !== request.messages) return;
        transcriptWindow.more(request.messages, box.clientHeight, box.clientWidth);
        renderMessages();
      } finally {
        if (loadingEarlier === request) { loadingEarlier = null; updateLoading(); }
      }
    }, 0));
  }
  $('#messages').addEventListener('scroll', () => loadEarlier(), { passive: true });

  function scheduleEarlier() {
    if (!Number($('#messages').dataset.historyStart)) {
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
    renderQueue();
    const item = selected();
    const transferInfo = item?.conversations?.find(entry => entry.sessionId === item.sessionId)?.transferContextInfo;
    const transferNote = $('#transfer-context-note');
    transferNote.classList.toggle('hidden', !transferInfo);
    if (transferInfo) {
      const context = transferInfo.hasSummary ? `压缩摘要${transferInfo.recentMessages ? '与完整近期轮次' : ''}` : transferInfo.recentMessages ? '完整近期轮次' : '省略说明（没有预算内可用的完整对话）';
      transferNote.textContent = `迁移的原始历史已保留。模型接续使用${context}${transferInfo.truncated ? '，超出预算的内容已省略' : ''}${transferInfo.opaqueCompact ? '；原生摘要无法跨会话复用' : ''}。旧附件仅引用路径或名称。`;
    }


    const sessionCredits = $('#session-credits');
    const showCredits = item?.provider === 'kiro' && !!item.sessionId;
    sessionCredits.classList.toggle('hidden', !showCredits);
    if (showCredits) {
      const total = state.messages.reduce((sum, message) => sum + (message.role === 'assistant' && !message.historyOnly && Number.isFinite(message.credits) ? message.credits : 0), 0);
      sessionCredits.textContent = `已用 ${total.toFixed(2)} 积分`;
      sessionCredits.title = '当前会话累计积分，以 CLI 已上报的用量为准';
    }

    const box = $('#messages');
    const historyStart = transcriptWindow.range(state.messages, box.clientHeight, box.clientWidth, currentOwner(), position?.key);
    box.dataset.historyStart = historyStart;
    if (!state.messages.length) {
      box.innerHTML = `<div class="empty-chat"><div class="empty-spark">${icon('sparkles')}</div><b>输入消息开始对话</b></div>`;
      return;
    }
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
      busy: state.busy, owner: currentOwner(),
      pending: receiving || pending ? activity : '',
    });
    viewport.end();
    scheduleEarlier();
  }

  const updateTranscript = createTranscriptRenderer();
  return {
    renderMessages,
    scheduleMessageRender,
    replayHistory,
    showHistoryLoading,
    get isReplayingHistory() { return replayingHistory; },
  };
}
