// Shared transcript presentation for live conversations and saved previews.
import { esc, icon } from '../../ui/dom.js';
import { renderUserText } from '../composer/attachment-view.js';
import { aiMarker } from '../../ui/indicators.js';
import { renderMarkdown, foldOutput } from '../../ui/markdown.js';

const creditsLabel = m => `已用 ${m.creditsEstimated ? '约 ' : ''}${m.credits.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 积分`;

function summarizeToolTitle(title, max = 72) {
  const raw = String(title || '工具调用');
  const single = raw.replace(/\s+/g, ' ').trim() || '工具调用';
  const truncated = single.length > max || /\r?\n/.test(raw);
  return { label: single.length > max ? `${single.slice(0, max - 1)}…` : single, truncated, raw };
}

const toolStatuses = { pending: '等待', in_progress: '执行中', completed: '完成', failed: '失败', cancelled: '已停止' };

// Initial HTML and live updates use exactly the same title, fallback input and status.
export function toolPresentation(message) {
  const { label, truncated, raw } = summarizeToolTitle(message.title);
  return {
    label, raw, input: message.input || (truncated ? raw : ''),
    status: message.status ?? '', statusLabel: toolStatuses[message.status] ?? message.status ?? '',
  };
}

function renderUserParts(message) {
  return (message.userParts ?? [message.text]).map(text => `<span class="user-part">${renderUserText(text)}</span>`).join('\n');
}

export function renderTranscriptMessage(m, index, { openDetails = new Set(), streaming = false } = {}) {
  if (m.role === 'status') return `<div class="transcript-status" role="note">${esc(m.text)}${Number.isFinite(m.credits) ? ` · ${creditsLabel(m)}` : ''}</div>`;
  if (m.role === 'tool') {
    const { label, raw, input, status, statusLabel } = toolPresentation(m);
    return `<details class="tool-card output-detail" data-detail="${index}" ${openDetails.has(String(index)) ? 'open' : ''}><summary class="transcript-disclosure" title="${esc(raw)}">${icon('chevron-right')} <span class="disclosure-label tool-title">${esc(label)}</span> <span class="tool-status" data-status="${esc(status)}">${esc(statusLabel)}</span></summary>${input ? `<pre class="tool-input">${esc(input)}</pre>` : ''}${m.output ? `<pre>${esc(m.output)}</pre>` : ''}</details>`;
  }
  if (m.role === 'thought') return `<details class="output-detail thought-card" data-detail="${index}" ${openDetails.has(String(index)) ? 'open' : ''}><summary class="transcript-disclosure">${icon('chevron-right')}<span class="disclosure-label">思考过程</span></summary><div class="markdown-output" data-output-index="${index}">${renderMarkdown(m.text)}</div></details>`;
  const status = m.error ? 'error' : streaming && !m.final ? 'streaming' : 'done';
  const marker = m.role === 'user' ? `<span class="user-marker${m.mainBot ? ' main-bot-marker' : ''}" aria-label="${m.mainBot ? '主 Bot' : '用户'}">${icon('chevron-right')}</span>` : aiMarker(status);
  const credits = m.role === 'assistant' && m.final && Number.isFinite(m.credits) ? `<div class="turn-credits"${m.creditsEstimated ? ' title="CLI 未返回本轮用量，按账户已用积分的变化估算"' : ''}>${creditsLabel(m)}</div>` : '';
  return `<div class="message ${m.role}">${marker}<div data-output-index="${index}" class="message-bubble ${m.role === 'assistant' ? 'markdown-output' : ''}">${m.role === 'assistant' ? renderMarkdown(m.text) : m.role === 'user' ? renderUserParts(m) : esc(m.text)}${credits}</div></div>`;
}

export function enhanceTranscript(box, offset = 0, openDetails = new Set()) {
  box.querySelectorAll('.markdown-output').forEach((output, index) => foldOutput(output, output.dataset.outputIndex ?? index + offset, openDetails));
  box.querySelectorAll('.markdown-output a').forEach(link => { link.target = '_blank'; link.rel = 'noopener noreferrer'; });
}
