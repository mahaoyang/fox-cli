import { createDisclosureMotion } from '../conversation/disclosure-motion.js';
import { bindMessagePaths } from '../conversation/local-paths.js';
import { $, hideModal } from '../../ui/dom.js';
import { historyPageReader } from './pages.js';
import { joinUserRuns } from '../conversation/user-runs.js';
import { renderTranscriptMessage, enhanceTranscript } from '../conversation/transcript.js';
import { createHistoryPageBuffer } from './page-buffer.js';

export function initHistoryPreview() {
  const modal = $('#history-preview-modal'), box = $('#history-preview-messages'), status = $('#history-preview-status');
  const disclosure = createDisclosureMotion(box);
  let target, loading = false, buffer;
  function clearRequest() { disclosure.stop(); target?.abort.abort(); buffer?.close(); buffer = undefined; }
  const close = () => { clearRequest(); target = null; hideModal(modal, () => box.replaceChildren()); };
  $('#history-preview-close').onclick = close;
  modal.querySelector('.modal-backdrop').onclick = close;
  modal.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  async function load(initial = false) {
    if (!target || loading || (!initial && !buffer?.more)) return;
    const current = target; loading = true;
    status.textContent = '加载中…'; status.classList.add('is-loading');
    try {
      const readPage = historyPageReader(`/api/instances/${current.profileId}/session-preview?sessionId=${encodeURIComponent(current.sessionId)}`);
      const data = initial
        ? await readPage({ signal: current.abort.signal })
        : await buffer.take();
      if (target !== current) return;
      if (!data) throw new Error('更早消息加载失败');
      if (initial) buffer = createHistoryPageBuffer({ isCurrent: () => target === current, readPage,
        historyVersion: data.historyVersion, before: data.before });
      status.onclick = null;
      $('#history-preview-title').textContent = data.title || '会话预览';
      const start = data.start ?? 0;
      const fragment = document.createElement('div');
      const { joined, followers } = joinUserRuns(data.messages);
      const rows = data.messages.map((m, i) => ({ message: m, index: i })).filter(row => !followers.has(row.index));
      fragment.innerHTML = rows.map(({ message, index }) => renderTranscriptMessage(joined.get(index) ?? message, start + index)).join('');
      current.messages.unshift(...data.messages);
      Array.from(fragment.children).forEach((node, i) => bindMessagePaths(node, current.messages, rows[i].message, current.profileId, current.sessionId));
      enhanceTranscript(fragment, start);
      disclosure.stop();
      const height = box.scrollHeight, top = box.scrollTop;
      box.prepend(...fragment.childNodes);
      if (initial) box.scrollTop = box.scrollHeight;
      else box.scrollTop = top + box.scrollHeight - height;
      status.textContent = buffer.more ? '上拉加载更早消息' : box.childElementCount ? '已到开头' : '暂无保存的对话';
      buffer.prefetch();
    } catch (e) { if (target === current) { status.textContent = e.message + ' · 点击重试'; status.onclick = () => load(initial); } }
    finally { if (target === current) { loading = false; status.classList.remove('is-loading'); } }
  }
  box.addEventListener('scroll', () => { if (box.scrollTop < 48) void load(); }, { passive: true });
  return (profileId, sessionId) => {
    box.dataset.profileContext = profileId; box.dataset.sessionContext = sessionId;
    clearRequest();
    target = { profileId, sessionId, messages: [], abort: new AbortController() }; loading = false;
    status.onclick = null; box.replaceChildren(); $('#history-preview-title').textContent = '会话预览';
    modal.classList.remove('hidden'); $('#history-preview-close').focus(); void load(true);
  };
}
