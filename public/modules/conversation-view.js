import { createFlowPanel } from './flow-panel.js';
import { createTranscriptWindow } from './transcript-window.js';
import { createTranscriptRenderer } from './transcript-renderer.js';
import { createTranscriptViewport } from './transcript-viewport.js';
import { $ } from './ui.js';

// Own transcript rendering and scroll-window behavior; message data stays in the app state.
export function createConversationView({ annotations, quiet = () => false, state, selected, renderQueue, isCompacting, compactElapsed, aiMarker, icon, esc }) {
  const transcriptWindow = createTranscriptWindow();
  const flowPanel = createFlowPanel({ selected, annotations });
  const storybookPanel = createFlowPanel({ selected, annotations, storybook: true });
  let replayingHistory = false;
  let loadingEarlier = null, historyRequest = null, owner, source;
  let messageRenderFrame, earlierTimer;
  let liveStartedAt = 0, liveTimer = null, liveOwner = null;
  let panelOwner, lastPanelSyncAt = 0, panelSyncTimer = null;
  const viewport = createTranscriptViewport($('#messages'));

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
  function formatTokens(n) {
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n));
  }
  function currentTurnTokens(messages) {
    let total = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'user') break;
      if (m.historyOnly) continue;
      if (m.role === 'assistant' || m.role === 'thought') {
        total += Number.isFinite(m.outputTokens) && m.outputTokens > 0 ? m.outputTokens : estimateTokens(m.text);
      }
    }
    return total;
  }
  function syncLiveTimer(active) {
    if (!active) {
      if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
      liveStartedAt = 0; liveOwner = null;
      return;
    }
    const key = currentOwner();
    if (liveOwner !== key || !liveStartedAt) { liveOwner = key; liveStartedAt = Date.now(); }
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

  function replayHistory(events, handleUpdate) {
    replayingHistory = true;
    try { for (const event of events || []) handleUpdate(event); }
    finally { replayingHistory = false; }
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
      source = state.messages; loadingEarlier = null;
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
    const key = currentOwner();
    const syncPanels = () => {
      panelOwner = key;
      lastPanelSyncAt = Date.now();
      if (panelSyncTimer) { clearTimeout(panelSyncTimer); panelSyncTimer = null; }
      flowPanel.sync(key, state.messages);
      storybookPanel.sync(key, state.messages);
    };
    if (panelOwner !== key || !state.busy || Date.now() - lastPanelSyncAt >= 250) syncPanels();
    else if (!panelSyncTimer) panelSyncTimer = setTimeout(syncPanels, 250);
    const item = selected();

    const sessionCredits = $('#session-credits');
    const showCredits = item?.provider === 'kiro' && !!item.sessionId;
    sessionCredits.classList.toggle('hidden', !showCredits);
    if (showCredits) {
      const counted = state.messages.filter(message => ['assistant', 'status'].includes(message.role) && !message.historyOnly && Number.isFinite(message.credits));
      const total = counted.reduce((sum, message) => sum + message.credits, 0), estimated = counted.some(message => message.creditsEstimated);
      sessionCredits.textContent = `已用 ${estimated ? '约 ' : ''}${total.toFixed(2)} 积分`;
      sessionCredits.title = estimated ? '当前会话累计积分。含中断回复和压缩的估算值，按账户已用积分的变化推算，同账户其他任务同时运行时不估算' : '当前会话累计积分，以 CLI 已上报的用量为准';
    }

    const box = $('#messages');
    const historyStart = transcriptWindow.range(state.messages, box.clientHeight, box.clientWidth, currentOwner(), position?.key);
    box.dataset.historyStart = historyStart;
    if (!state.messages.length) {
      if (historyRequest?.owner === currentOwner()) box.replaceChildren();
      else {
        const hint = item ? '输入消息开始对话' : '新建会话开始';
        if (box.querySelector('.empty-chat > b')?.textContent !== hint) {
          box.innerHTML = `<div class="empty-chat"><div class="empty-spark">${icon('sparkles')}</div><b>${hint}</b></div>`;
        }
      }
      syncLiveTimer(false);
      viewport.end();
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
    const turnTokens = currentTurnTokens(state.messages);
    const tokensBadge = turnTokens > 0 ? `<span id="live-tokens"> · ↓ ${formatTokens(turnTokens)} tokens</span>` : '';
    const activity = `<div class="message assistant receiving-preview" data-live-status="${status}" role="status" aria-live="off" aria-label="${label}">${aiMarker('activity')}<div class="reply-activity"><span class="reply-activity-label">${label}${elapsedBadge}${tokensBadge}</span><span class="receiving-text" dir="auto"><span class="reply-tail">${detail}</span></span></div></div>`;
    updateTranscript(box, state.messages, historyStart, {
      busy: state.busy, owner: currentOwner(), quiet: quiet(),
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
