import { api } from '../../core/api.js';
import { esc } from '../../ui/dom.js';

const KINDS = [
  ['image', /\.(png|jpe?g|webp|gif|svg|bmp)$/i],
  ['video', /\.(mp4|webm|mov|mkv|avi)$/i],
  ['audio', /\.(mp3|wav|ogg|flac|m4a|aac)$/i],
];
const ICONS = { image: '🖼️', video: '🎬', audio: '🎵' };
export const assetKind = name => KINDS.find(([, pattern]) => pattern.test(name))?.[0] || '';

function formatBytes(bytes = 0) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function renderNodes(nodes = [], depth = 0) {
  if (!Array.isArray(nodes) || !nodes.length) return depth === 0 ? '<div class="asset-tree-empty">暂无文件</div>' : '';
  return nodes.map(node => {
    const rel = esc(node.relPath);
    if (node.type === 'dir') {
      const count = Array.isArray(node.children) ? node.children.length : 0;
      return `
        <details class="asset-tree-dir"${depth === 0 ? ' open' : ''}>
          <summary class="asset-tree-dir-head" data-asset-rel="${rel}" title="单击展开，双击在文件管理器中打开">
            <span class="asset-tree-name">📁 ${esc(node.name)}</span>
            <span class="asset-tree-meta">${count} 项</span>
            <button type="button" class="asset-tree-open-btn" data-open-rel="${rel}" title="在文件管理器中打开">打开</button>
          </summary>
          <div class="asset-tree-children">${renderNodes(node.children, depth + 1)}</div>
        </details>
      `;
    }
    const icon = /^(text\/|application\/json)/.test(node.mime) ? '📄' : ICONS[assetKind(node.name)] || '📎';
    return `
      <div class="asset-tree-file" role="button" tabindex="0" data-asset-rel="${rel}" title="${rel}（双击打开）">
        <span class="asset-tree-name">${icon} ${esc(node.name)}</span>
        <span class="asset-tree-meta">${formatBytes(node.size)}</span>
      </div>
    `;
  }).join('');
}

// The directories as they are on disk. One click folds, a double click or Enter on a file opens; open() decides with what.
export function createAssetTree({ root, count, getStatus, open }) {
  function titleOf({ label, relPath, channelId }) {
    const name = channelId && (getStatus()?.channels || []).find(channel => channel.channel_id === channelId)?.name;
    return name ? `${name} (${channelId})` : label || relPath;
  }

  // isCurrent tells whether this is still the latest refresh of the panel.
  async function load(scope, isCurrent) {
    if (!root) return;
    try {
      const query = new URLSearchParams();
      if (scope.startsWith('channel:')) query.set('channel', scope.slice('channel:'.length));
      else if (scope === 'shared') query.set('scope', 'shared');
      const data = await api(`/api/channels/assets/tree?${query}`);
      if (!isCurrent()) return;
      const roots = Array.isArray(data?.roots) ? data.roots : [];
      if (count) {
        count.textContent = data?.fileCount || data?.dirCount
          ? `（${data.dirCount || 0} 目录 · ${data.fileCount || 0} 文件${data.truncated ? '，仅显示部分' : ''}）`
          : '（空）';
      }
      root.innerHTML = roots.map(item => `
        <div class="asset-tree-root">
          <div class="asset-tree-root-head">
            <b>${esc(titleOf(item))}</b>
            <button type="button" class="asset-tree-open-btn" data-open-rel="${esc(item.relPath)}" title="在文件管理器中打开">打开目录</button>
          </div>
          <div class="asset-tree-children">${renderNodes(item.children)}</div>
        </div>
      `).join('') || '<div class="asset-tree-empty">暂无目录，Agent 或用户放入文件后将自动发现。</div>';
    } catch (error) {
      if (isCurrent()) root.innerHTML = `<div class="asset-tree-empty">目录扫描失败：${esc(error.message || error)}</div>`;
    }
  }

  root?.addEventListener('click', event => {
    const button = event.target.closest('[data-open-rel]');
    // The second click of a double click opens the directory and must not fold it again.
    if (button || event.detail > 1) event.preventDefault();
    if (button && event.detail < 2) void open(button.dataset.openRel);
  });
  root?.addEventListener('dblclick', event => {
    const row = event.target.closest('[data-asset-rel]');
    if (row && !event.target.closest('[data-open-rel]')) void open(row.dataset.assetRel);
  });
  root?.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !event.target.matches('.asset-tree-file')) return;
    event.preventDefault();
    void open(event.target.dataset.assetRel);
  });

  return { load };
}
