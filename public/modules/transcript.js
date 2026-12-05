// Shared transcript presentation for live conversations and saved previews.
import { esc, icon } from './ui.js';
import { renderUserText } from './attachment-view.js';
import { aiMarker } from './indicators.js';
import { renderMarkdown, foldOutput } from '../output.js';

const creditsLabel = m => `已用 ${m.creditsEstimated ? '约 ' : ''}${m.credits.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 积分`;
const formatTokens = n => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n));
const tokenRateSpan = m => {
  if (!Number.isFinite(m.outputTokens) || m.outputTokens <= 0) return '';
  const elapsed = Number.isFinite(m.streamElapsedMs) ? `${(m.streamElapsedMs / 1000).toFixed(1)}s` : '';
  const exactTokens = Math.round(m.outputTokens).toLocaleString('en-US');
  const approx = m.outputTokensEstimated ? '约 ' : '';
  const rateText = Number.isFinite(m.tokenRate) && m.tokenRate > 0 ? ` · ${approx}${m.tokenRate.toFixed(1)} tok/s` : '';
  const title = m.outputTokensEstimated
    ? `CLI 未返回输出 token 数，按输出字符估算 · 约 ${exactTokens} tokens${elapsed ? ` · 耗时 ${elapsed}` : ''}`
    : `输出 ${exactTokens} tokens${elapsed ? ` · 耗时 ${elapsed}` : ''}`;
  return `<span title="${esc(title)}">↓ ${approx}${formatTokens(m.outputTokens)} tokens${rateText}</span>`;
};

function summarizeToolTitle(title, max = 72) {
  const raw = String(title || '工具调用');
  const single = raw.replace(/\s+/g, ' ').trim() || '工具调用';
  const truncated = single.length > max || /\r?\n/.test(raw);
  return { label: single.length > max ? `${single.slice(0, max - 1)}…` : single, truncated, raw };
}

export function renderTranscriptMessage(m, index, { openDetails = new Set(), streaming = false } = {}) {
  if (m.role === 'status') return `<div class="transcript-status" role="note">${esc(m.text)}${Number.isFinite(m.credits) ? ` · ${creditsLabel(m)}` : ''}</div>`;
  if (m.role === 'tool') {
    const labels = { pending: '等待', in_progress: '执行中', completed: '完成', failed: '失败', cancelled: '已停止' };
    const { label, truncated, raw } = summarizeToolTitle(m.title);
    const input = m.input || (truncated ? raw : '');
    return `<details class="tool-card output-detail" data-detail="${index}" ${openDetails.has(String(index)) ? 'open' : ''}><summary title="${esc(raw)}">${icon('chevron-right')} <span class="tool-title">${esc(label)}</span> <span class="tool-status" data-status="${esc(m.status)}">${esc(labels[m.status] || m.status)}</span></summary>${input ? `<pre class="tool-input">${esc(input)}</pre>` : ''}${m.output ? `<pre>${esc(m.output)}</pre>` : ''}</details>`;
  }
  if (m.role === 'thought') return `<details class="output-detail thought-card" data-detail="${index}" ${openDetails.has(String(index)) ? 'open' : ''}><summary>${icon('chevron-right')}思考过程</summary><div class="markdown-output" data-output-index="${index}">${renderMarkdown(m.text)}</div></details>`;
  const status = m.error ? 'error' : streaming && !m.final ? 'streaming' : 'done';
  const marker = m.role === 'user' ? '<span class="user-marker" aria-label="用户">&gt;</span>' : aiMarker(status);
  const ratePart = m.role === 'assistant' && (m.final || streaming) ? tokenRateSpan(m) : '';
  const creditsPart = m.role === 'assistant' && m.final && Number.isFinite(m.credits) ? `<span${m.creditsEstimated ? ' title="CLI 未返回本轮用量，按账户已用积分的变化估算"' : ''}>${creditsLabel(m)}</span>` : '';
  const metaParts = [ratePart, creditsPart].filter(Boolean);
  const credits = metaParts.length ? `<div class="turn-credits">${metaParts.join(' · ')}</div>` : '';
  return `<div class="message ${m.role}">${marker}<div data-output-index="${index}" class="message-bubble ${m.role === 'assistant' ? 'markdown-output' : ''}">${m.role === 'assistant' ? renderMarkdown(m.text) : m.role === 'user' ? renderUserText(m.text) : esc(m.text)}${credits}</div></div>`;
}

export function enhanceTranscript(box, offset = 0, openDetails = new Set()) {
  box.querySelectorAll('.markdown-output').forEach((output, index) => foldOutput(output, output.dataset.outputIndex ?? index + offset, openDetails));
  box.querySelectorAll('.markdown-output a').forEach(link => { link.target = '_blank'; link.rel = 'noopener noreferrer'; });
}
