import { api } from '../../core/api.js';
import { $, confirmAction, esc } from '../../ui/dom.js';
import { cleanupFiles, cleanupSummary, runCleanupAction } from './cleanup.js';

const ASSET_CATEGORY_LABELS = {
  character: '人物',
  bgm: 'BGM',
  sfx: '音效',
  branding: '品牌/片头',
  template: '模板/字体',
  other: '其他',
};

// Long-lived channel assets: filtering, review, import, editing and the directory tree.
export function createAssetPanel({ panel: panelAssets, toast, getStatus }) {
  const assetFilterScope = $('#asset-filter-scope');
  const assetFilterCategory = $('#asset-filter-category');
  const assetOpenDirBtn = $('#asset-open-dir-btn');
  const assetRefreshBtn = $('#asset-refresh-btn');
  const assetOpenAddBtn = $('#asset-open-add-btn');
  const auditStatus = $('#asset-audit-status');
  const auditResults = $('#asset-audit-results');
  const transferControls = $('#asset-transfer-controls');
  const transferSource = $('#asset-transfer-source');
  const transferTarget = $('#asset-transfer-target');
  const assetAddModal = $('#asset-add-modal');
  const assetAddCloseBtn = $('#asset-add-close');
  const assetModalTitle = $('#asset-modal-title');
  const assetEditNameField = $('#asset-edit-name-field');
  const assetEditCatField = $('#asset-edit-cat-field');
  const assetInputName = $('#asset-input-name');
  const assetInputCategory = $('#asset-input-category');
  const assetInputScope = $('#asset-input-scope');
  const assetInputRole = $('#asset-input-role');
  const assetInputNotes = $('#asset-input-notes');
  const assetDropzone = $('#channel-asset-dropzone');
  const assetFileInput = $('#asset-file-input');
  const assetDropzoneTitle = $('#asset-dropzone-title');
  const assetEditActions = $('#asset-edit-actions');
  const assetEditCancelBtn = $('#asset-edit-cancel');
  const assetEditSaveBtn = $('#asset-edit-save');
  const assetsSummaryEl = $('#channel-assets-summary');
  const assetsReviewEl = $('#channel-assets-review');
  const assetsListEl = $('#channel-assets-list');
  let lastAssets = [];
  let assetRefreshRevision = 0;
  let assetModalRevision = 0;
  let assetUploads = Promise.resolve();
  let auditRevision = 0;
  let editingAssetId = null;
  let assetFilterTouched = false;

  function syncAssetChannelOptions(channels = []) {
    if (!assetFilterScope || !assetInputScope) return;
    const prevFilter = assetFilterScope.value || '';
    const prevInput = assetInputScope.value || 'shared';

    const channelOpts = channels.map(ch => {
      const cid = ch.channel_id || ch.id || '';
      const label = ch.name ? `${ch.name} (${cid})` : cid;
      return `<option value="channel:${esc(cid)}">${esc(label)}</option>`;
    }).join('');

    const activeChannels = channels.filter(ch => ch.status !== 'archived');
    const activeChannelOpts = activeChannels.map(ch => {
      const id = ch.channel_id || ch.id;
      return `<option value="channel:${esc(id)}">${esc(ch.name || id)}</option>`;
    }).join('');
    assetFilterScope.innerHTML = `${channelOpts}<option value="shared">仅全局共享</option><option value="unassigned">待认领</option><option value="all">全部素材</option>`;
    assetInputScope.innerHTML = `<option value="shared">全局共享（多频道共用）</option><option value="unassigned">待认领</option>${activeChannelOpts}`;

    const firstChannel = activeChannels[0] || channels[0];
    const defaultFilter = firstChannel ? `channel:${firstChannel.channel_id || firstChannel.id || ''}` : 'all';
    if (assetFilterTouched && [...assetFilterScope.options].some(o => o.value === prevFilter)) {
      assetFilterScope.value = prevFilter;
    } else if ([...assetFilterScope.options].some(o => o.value === defaultFilter)) {
      assetFilterScope.value = defaultFilter;
    } else {
      assetFilterScope.value = 'all';
    }
    if ([...assetInputScope.options].some(o => o.value === prevInput)) assetInputScope.value = prevInput;
  }

  async function refreshAudit() {
    const revision = ++auditRevision;
    auditStatus.textContent = '正在巡检…';
    try {
      const audit = await api('/api/channels/assets/audit');
      if (revision !== auditRevision) return;
      auditStatus.textContent = `待认领 ${audit.unassigned.length} 项，孤儿 ${audit.orphans.length} 项，断链 ${audit.missing.length} 项，无引用托管副本 ${audit.unreferenced.length} 份。`;
      auditResults.innerHTML = [
        ...audit.orphans.map(item => `孤儿：${item.name}（${item.channel_id}）`),
        ...audit.missing.map(item => `断链：${item.name}（${item.path}）`),
        ...audit.unassigned.map(item => `待认领：${item.name}${item.former_channel_id ? `（${item.former_channel_id}）` : ''}`),
      ].map(text => `<li>${esc(text)}</li>`).join('');
      const channels = getStatus()?.channels || [];
      const old = transferSource.value;
      const sources = new Set([...audit.orphans.map(item => item.channel_id), ...audit.unassigned.map(item => item.former_channel_id),
        ...channels.map(ch => ch.channel_id || ch.id)].filter(Boolean));
      transferSource.innerHTML = [...sources].map(id => `<option value="${esc(id)}">${esc(id)}</option>`).join('');
      if (sources.has(old)) transferSource.value = old;
      transferTarget.innerHTML = '<option value="">待认领</option><option value="shared">转为共享</option>' + channels.filter(ch => ch.status !== 'archived').map(ch => {
        const id = ch.channel_id || ch.id;
        return `<option value="channel:${esc(id)}">${esc(ch.name || id)}</option>`;
      }).join('');
      transferControls.classList.toggle('hidden', sources.size === 0);
    } catch (error) {
      if (revision === auditRevision) auditStatus.textContent = `巡检失败：${error.message || error}`;
    }
  }

  $('#asset-audit')?.addEventListener('click', () => void refreshAudit());
  $('#asset-transfer')?.addEventListener('click', event => void runCleanupAction(event.currentTarget, toast, async () => {
    const source = transferSource.value;
    const destination = transferTarget.value;
    if (!source || destination === `channel:${source}`) throw new Error('请选择其他归属');
    const label = transferTarget.selectedOptions[0].textContent;
    if (!await confirmAction({ title: '批量调整素材归属', confirmLabel: '应用归属', body:
      `<p>将 ${esc(source)} 的专属及待认领素材调整为「${esc(label)}」。</p>` })) return;
    const result = await api(`/api/channels/${encodeURIComponent(source)}/transfer-assets`, 'POST', {
      target: destination.startsWith('channel:') ? destination.slice(8) : '',
      shared: destination === 'shared',
    });
    toast(`已更新 ${result.updated} 项素材归属。`);
    await Promise.all([refreshAudit(), refreshAssets()]);
  }));
  $('#asset-cleanup')?.addEventListener('click', event => void runCleanupAction(event.currentTarget, toast, async () => {
    const endpoint = '/api/channels/assets/cleanup';
    const plan = await api(endpoint);
    if (!plan.files.length) { toast('没有可清理的托管副本'); return; }
    if (!await confirmAction({ title: '清理无引用托管副本', confirmLabel: '永久清理', danger: true,
      body: `<p>将永久清理 ${plan.files.length} 份无引用托管副本。</p>${cleanupFiles(plan.files)}` })) return;
    toast(cleanupSummary(await api(endpoint, 'POST', { confirmation: plan.confirmation })));
    await refreshAudit();
  }));

  async function refreshAssets() {
    if (!assetsListEl) return;
    const revision = ++assetRefreshRevision;
    assetsListEl.innerHTML = '<p class="settings-note">正在加载素材库…</p>';
    try {
      const scopeVal = assetFilterScope?.value || 'all';
      const catVal = assetFilterCategory?.value || '';
      const qs = new URLSearchParams();
      if (scopeVal.startsWith('channel:')) {
        qs.set('channel', scopeVal.slice('channel:'.length));
      } else if (scopeVal !== 'all') {
        qs.set('scope', scopeVal);
      }
      if (catVal) qs.set('category', catVal);
      const res = await api(`/api/channels/assets?${qs.toString()}`);
      if (revision === assetRefreshRevision) renderAssets(res?.assets || []);
      loadAssetTree(scopeVal, revision);
    } catch (error) {
      if (revision === assetRefreshRevision) assetsListEl.innerHTML = `<p class="settings-note">加载失败：${esc(error.message || error)}</p>`;
    }
  }

  const assetsTreeEl = $('#channel-assets-tree');
  const assetsTreeCountEl = $('#channel-assets-tree-count');

  function formatAssetBytes(bytes = 0) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function renderAssetTreeNodes(nodes = [], depth = 0) {
    if (!Array.isArray(nodes) || !nodes.length) {
      return depth === 0 ? '<div class="asset-tree-empty">暂无文件</div>' : '';
    }
    return nodes.map((node) => {
      if (node.type === 'dir') {
        const count = Array.isArray(node.children) ? node.children.length : 0;
        return `
          <details class="asset-tree-dir"${depth === 0 ? ' open' : ''}>
            <summary class="asset-tree-dir-head">
              <span class="asset-tree-name">📁 ${esc(node.name)}</span>
              <span class="asset-tree-meta">${count} 项</span>
              <button type="button" class="asset-tree-open-btn" data-open-rel="${esc(node.relPath)}" title="在文件管理器中打开">打开</button>
            </summary>
            <div class="asset-tree-children">${renderAssetTreeNodes(node.children || [], depth + 1)}</div>
          </details>
        `;
      }
      const url = `/api/channels/assets/tree-file?path=${encodeURIComponent(node.relPath)}`;
      const icon = /^(text\/|application\/json)/.test(node.mime) ? '📄' : (ASSET_IMG_EXT_RE.test(node.name) ? '🖼️' : (ASSET_VID_EXT_RE.test(node.name) ? '🎬' : (ASSET_AUD_EXT_RE.test(node.name) ? '🎵' : '📎')));
      return `
        <a class="asset-tree-file" href="${url}" target="_blank" rel="noopener" title="${esc(node.relPath)}">
          <span class="asset-tree-name">${icon} ${esc(node.name)}</span>
          <span class="asset-tree-meta">${formatAssetBytes(node.size)}</span>
        </a>
      `;
    }).join('');
  }

  async function loadAssetTree(scopeVal = 'all', revision = assetRefreshRevision) {
    if (!assetsTreeEl) return;
    try {
      const qs = new URLSearchParams();
      if (scopeVal.startsWith('channel:')) {
        qs.set('channel', scopeVal.slice('channel:'.length));
      } else if (scopeVal === 'shared') {
        qs.set('scope', 'shared');
      }
      const data = await api(`/api/channels/assets/tree?${qs.toString()}`);
      if (revision !== assetRefreshRevision) return;
      const roots = Array.isArray(data?.roots) ? data.roots : [];
      if (assetsTreeCountEl) {
        assetsTreeCountEl.textContent = data?.fileCount || data?.dirCount
          ? `（${data.dirCount || 0} 目录 · ${data.fileCount || 0} 文件${data.truncated ? '，仅显示部分' : ''}）`
          : '（空）';
      }
      if (!roots.length) {
        assetsTreeEl.innerHTML = '<div class="asset-tree-empty">暂无目录，Agent 或用户放入文件后将自动发现。</div>';
        return;
      }
      assetsTreeEl.innerHTML = roots.map((root) => {
        let title = root.label || root.relPath;
        if (root.channelId) {
          const ch = (getStatus()?.channels || []).find((c) => c.channel_id === root.channelId);
          if (ch?.name) title = `${ch.name} (${root.channelId})`;
        }
        return `
          <div class="asset-tree-root">
            <div class="asset-tree-root-head">
              <b>${esc(title)}</b>
              <button type="button" class="asset-tree-open-btn" data-open-rel="${esc(root.relPath)}" title="在文件管理器中打开">打开目录</button>
            </div>
            <div class="asset-tree-children">${renderAssetTreeNodes(root.children || [], 0)}</div>
          </div>
        `;
      }).join('');
    } catch (error) {
      if (revision === assetRefreshRevision) {
        assetsTreeEl.innerHTML = `<div class="asset-tree-empty">目录扫描失败：${esc(error.message || error)}</div>`;
      }
    }
  }

  assetsTreeEl?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-open-rel]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const relPath = btn.getAttribute('data-open-rel') || '';
    try {
      await api('/api/channels/assets/open-dir', 'POST', { relPath });
    } catch (error) {
      toast(error);
    }
  });

  const ASSET_QUICK_CATS = [
    ['character', '人物'],
    ['bgm', '背景音乐'],
    ['sfx', '音效'],
    ['branding', '片头/Logo'],
    ['template', '字体/模板'],
    ['other', '其他'],
  ];

  const ASSET_IMG_EXT_RE = /\.(png|jpe?g|webp|gif|svg|bmp)$/i;
  const ASSET_VID_EXT_RE = /\.(mp4|webm|mov|mkv|avi)$/i;
  const ASSET_AUD_EXT_RE = /\.(mp3|wav|ogg|flac|m4a|aac)$/i;
  const assetRecentImportedEl = $('#asset-recent-imported');

  function renderAssetCatOptions(selectedCat) {
    return ASSET_QUICK_CATS.map(([cat, label]) =>
      `<option value="${cat}"${cat === selectedCat ? ' selected' : ''}>${label}</option>`
    ).join('');
  }

  function renderAssetThumb(asset, compact = false) {
    if (!asset?.id || asset.exists === false) return '';
    const ref = String(asset.path || asset.name || '');
    const url = `/api/channels/assets/${encodeURIComponent(asset.id)}/file`;
    const cls = compact ? 'asset-thumb is-compact' : 'asset-thumb';
    if (ASSET_IMG_EXT_RE.test(ref)) {
      return `<div class="${cls}"><img src="${url}" alt="" loading="lazy" /></div>`;
    }
    if (ASSET_VID_EXT_RE.test(ref)) {
      return `<div class="${cls} is-video"><video src="${url}#t=0.1" preload="metadata" muted playsinline></video><span class="asset-thumb-badge">视频</span></div>`;
    }
    return '';
  }

  function renderAssetCardPreview(asset) {
    const ref = String(asset.path || asset.name || '');
    const ext = (ref.match(/\.([a-z0-9]+)$/i)?.[1] || '').toUpperCase();
    const url = asset?.id ? `/api/channels/assets/${encodeURIComponent(asset.id)}/file` : '';
    if (asset?.exists !== false && url && ASSET_IMG_EXT_RE.test(ref)) {
      return `<img src="${url}" alt="" loading="lazy" />`;
    }
    if (asset?.exists !== false && url && ASSET_VID_EXT_RE.test(ref)) {
      return `<video src="${url}#t=0.1" preload="metadata" muted playsinline></video><span class="asset-thumb-badge">视频</span>`;
    }
    if (ASSET_AUD_EXT_RE.test(ref)) {
      return `<div class="asset-card-placeholder"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#play"></use></svg><span>${esc(ext || 'AUDIO')}</span></div>`;
    }
    return `<div class="asset-card-placeholder"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#paperclip"></use></svg><span>${esc(ext || 'FILE')}</span></div>`;
  }

  function renderAssets(items = []) {
    if (!assetsListEl) return;
    lastAssets = Array.isArray(items) ? items : [];
    const reviewItems = items.filter(a => Array.isArray(a.tags) && a.tags.includes('needs_review'));
    const normalItems = items.filter(a => !Array.isArray(a.tags) || !a.tags.includes('needs_review'));

    if (assetsSummaryEl) {
      const counts = {};
      for (const a of normalItems) {
        counts[a.category] = (counts[a.category] || 0) + 1;
      }
      const catSummary = ASSET_QUICK_CATS
        .filter(([k]) => counts[k])
        .map(([k, label]) => `<span class="status-badge">${label} ${counts[k]}</span>`)
        .join('');
      assetsSummaryEl.innerHTML = `
        <span class="settings-note">共 <b>${items.length}</b> 个素材</span>
        ${reviewItems.length ? `<span class="status-badge warn">待归类 ${reviewItems.length}</span>` : ''}
        ${catSummary}
      `;
    }

    if (assetsReviewEl) {
      if (!reviewItems.length) {
        assetsReviewEl.classList.add('hidden');
        assetsReviewEl.innerHTML = '';
      } else {
        assetsReviewEl.classList.remove('hidden');
        assetsReviewEl.innerHTML = `
          <div class="asset-review-head">
            <b>待人工归类 (${reviewItems.length})</b>
            <span class="settings-note">以下文件无法高置信度自动判断分类，请点选归类</span>
          </div>
          <div class="asset-review-list">
            ${reviewItems.map(a => `
              <div class="asset-review-row" data-asset-id="${esc(a.id)}">
                <div class="asset-review-name">
                  ${renderAssetThumb(a, true)}
                  <b>${esc(a.name)}</b>
                  <span class="status-badge">${a.scope === 'shared' ? '全局共享' : `频道: ${esc(a.channel_id)}`}</span>
                </div>
                <div class="asset-review-cats">
                  ${ASSET_QUICK_CATS.map(([cat, label]) => `
                    <button type="button" class="compact-action" data-asset-classify="${esc(a.id)}" data-cat="${cat}">${label}</button>
                  `).join('')}
                  <button type="button" class="compact-action danger" data-asset-delete="${esc(a.id)}" data-managed="${a.storage_mode === 'managed' ? '1' : '0'}">删除</button>
                </div>
              </div>
            `).join('')}
          </div>
        `;
      }
    }

    if (!normalItems.length) {
      assetsListEl.innerHTML = reviewItems.length
        ? '<p class="settings-note">以上待归类文件确认后将显示在这里。</p>'
        : '<p class="settings-note">当前筛选下还没有 IP 素材。直接把人物立绘、BGM、音效、片头、字体等文件拖入上方即可。</p>';
      return;
    }
    assetsListEl.innerHTML = normalItems.map(a => {
      const scopeText = a.inherited
        ? '继承'
        : a.scope === 'shared'
          ? '共享'
          : a.scope === 'unassigned' ? '待认领'
            : (getStatus()?.channels?.find(c => c.channel_id === a.channel_id)?.name || a.channel_id || '频道');
      const tip = [a.name, a.role_key ? `槽位: ${a.role_key}` : '', a.notes || ''].filter(Boolean).join(' · ');
      return `
        <div class="asset-card" data-asset-id="${esc(a.id)}">
          <div class="asset-card-preview">
            ${renderAssetCardPreview(a)}
            ${!a.exists ? '<span class="asset-thumb-badge" style="left:4px;right:auto;background:rgba(210,153,34,0.85)">缺失</span>' : ''}
            <div class="asset-card-actions">
              <button type="button" class="asset-card-action-btn" data-asset-edit="${esc(a.id)}" title="编辑素材" aria-label="编辑素材">
                <svg class="lucide" aria-hidden="true"><use href="/icons.svg#pencil"></use></svg>
              </button>
              <button type="button" class="asset-card-action-btn is-danger" data-asset-delete="${esc(a.id)}" data-managed="${a.storage_mode === 'managed' ? '1' : '0'}" title="删除素材" aria-label="删除素材">
                <svg class="lucide" aria-hidden="true"><use href="/icons.svg#trash-2"></use></svg>
              </button>
            </div>
          </div>
          <div class="asset-card-body">
            <div class="asset-card-name" title="${esc(tip)}">${esc(a.name)}</div>
            <div class="asset-card-controls">
              <select class="asset-cat-select" data-asset-cat-select="${esc(a.id)}" title="调整素材分类">
                ${renderAssetCatOptions(a.category)}
              </select>
              <span class="asset-card-scope" title="${esc(scopeText)}">${esc(scopeText)}</span>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderRecentImported(items = []) {
    if (!assetRecentImportedEl) return;
    if (!items.length) {
      assetRecentImportedEl.classList.add('hidden');
      assetRecentImportedEl.innerHTML = '';
      return;
    }
    assetRecentImportedEl.classList.remove('hidden');
    assetRecentImportedEl.innerHTML = `
      <div class="settings-note" style="margin:0 0 2px">本次已导入 ${items.length} 个素材（可下拉调整自动识别的分类，不改即认可）：</div>
      ${items.map(a => `
        <div class="asset-recent-row" data-asset-id="${esc(a.id)}">
          <div class="asset-recent-name">
            ${renderAssetThumb(a, true)}
            <span title="${esc(a.name)}">${esc(a.name)}</span>
          </div>
          <select class="asset-cat-select" data-asset-cat-select="${esc(a.id)}" title="调整素材分类">
            ${renderAssetCatOptions(a.category)}
          </select>
        </div>
      `).join('')}
    `;
  }

  function uploadAssetFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    const revision = assetModalRevision;
    const scopeVal = assetInputScope?.value || 'shared';
    const roleKey = assetInputRole?.value.trim() || '';
    const notes = assetInputNotes?.value.trim() || '';
    if (assetFileInput) assetFileInput.value = '';
    assetUploads = assetUploads.then(() => importAssetFiles(files, { revision, scopeVal, roleKey, notes })).catch(error => toast(error));
  }

  async function importAssetFiles(files, { revision, scopeVal, roleKey, notes }) {
    const isChannel = scopeVal.startsWith('channel:');
    let autoCount = 0;
    let reviewCount = 0;
    const imported = [];
    const failures = [];
    if (revision === assetModalRevision) {
      if (assetDropzoneTitle) assetDropzoneTitle.textContent = `正在导入 ${files.length} 个素材…`;
      assetDropzone?.classList.add('is-uploading');
    }

    try {
      for (const file of files) {
        try {
          const res = await fetch('/api/channels/assets/upload', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-File-Name': encodeURIComponent(file.name || 'asset.bin'),
              'X-Category': 'auto',
              'X-Scope': encodeURIComponent(scopeVal),
              'X-Channel': encodeURIComponent(isChannel ? scopeVal.slice('channel:'.length) : ''),
              'X-Role-Key': encodeURIComponent(roleKey),
              'X-Notes': encodeURIComponent(notes),
            },
            body: file,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || `导入 ${file.name} 失败`);
          if (data?.asset) imported.push(data.asset);
          if (data?.classification?.needs_review) reviewCount += 1;
          else autoCount += 1;
        } catch (error) {
          failures.push(`${file.name}：${error.message || error}`);
        }
      }
      if (revision === assetModalRevision) {
        if (assetInputRole?.value.trim() === roleKey) assetInputRole.value = '';
        if (assetInputNotes?.value.trim() === notes) assetInputNotes.value = '';
        renderRecentImported(imported);
      }
      const successCount = autoCount + reviewCount;
      if (failures.length) toast(`已导入 ${successCount}/${files.length} 个素材。${failures[0]}`);
      else if (reviewCount) toast(`已导入 ${successCount} 个素材（自动归类 ${autoCount} 个，待确认 ${reviewCount} 个）`);
      else toast(`已自动归类并托管 ${autoCount} 个素材`);
      if (successCount) void refreshAssets();
    } finally {
      if (revision === assetModalRevision) resetAssetUploadIndicator();
    }
  }

  function resetAssetUploadIndicator() {
    assetDropzone?.classList.remove('is-uploading');
    if (assetDropzoneTitle) assetDropzoneTitle.textContent = '拖入素材文件到这里，或点击选择文件';
  }

  assetFilterScope?.addEventListener('change', () => {
    assetFilterTouched = true;
    void refreshAssets();
  });
  assetFilterCategory?.addEventListener('change', () => void refreshAssets());
  assetRefreshBtn?.addEventListener('click', () => void refreshAssets());

  assetOpenDirBtn?.addEventListener('click', async () => {
    assetOpenDirBtn.disabled = true;
    try {
      await api('/api/channels/assets/open-dir', 'POST');
    } catch (error) {
      toast(error);
    } finally {
      assetOpenDirBtn.disabled = false;
    }
  });

  function openAssetAddModal() {
    ++assetModalRevision;
    resetAssetUploadIndicator();
    editingAssetId = null;
    if (assetModalTitle) assetModalTitle.textContent = '添加长期 IP 素材';
    assetEditNameField?.classList.add('hidden');
    assetEditCatField?.classList.add('hidden');
    assetEditActions?.classList.add('hidden');
    assetDropzone?.classList.remove('hidden');
    if (assetInputScope && assetFilterScope) {
      const currentScope = assetFilterScope.value;
      if (currentScope && currentScope !== 'all' && [...assetInputScope.options].some(option => option.value === currentScope)) {
        assetInputScope.value = currentScope;
        assetInputScope.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    if (assetInputRole) assetInputRole.value = '';
    if (assetInputNotes) assetInputNotes.value = '';
    renderRecentImported([]);
    assetAddModal?.classList.remove('hidden');
  }

  function openAssetEditModal(asset) {
    if (!asset) return;
    ++assetModalRevision;
    resetAssetUploadIndicator();
    editingAssetId = asset.id;
    if (assetModalTitle) assetModalTitle.textContent = '编辑 IP 素材';
    assetEditNameField?.classList.remove('hidden');
    assetEditCatField?.classList.remove('hidden');
    assetEditActions?.classList.remove('hidden');
    assetDropzone?.classList.add('hidden');
    renderRecentImported([]);
    if (assetInputName) assetInputName.value = asset.name || '';
    if (assetInputCategory) {
      assetInputCategory.value = asset.category || 'other';
      assetInputCategory.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (assetInputScope) {
      const scope = asset.channel_id ? `channel:${asset.channel_id}` : asset.scope;
      assetInputScope.value = [...assetInputScope.options].some(option => option.value === scope) ? scope : 'unassigned';
      assetInputScope.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (assetInputRole) assetInputRole.value = asset.role_key || '';
    if (assetInputNotes) assetInputNotes.value = asset.notes || '';
    assetAddModal?.classList.remove('hidden');
  }

  function closeAssetModal() {
    ++assetModalRevision;
    resetAssetUploadIndicator();
    editingAssetId = null;
    assetAddModal?.classList.add('hidden');
  }

  assetOpenAddBtn?.addEventListener('click', () => openAssetAddModal());
  assetAddCloseBtn?.addEventListener('click', () => closeAssetModal());
  assetEditCancelBtn?.addEventListener('click', () => closeAssetModal());
  assetAddModal?.querySelector('.modal-backdrop')?.addEventListener('click', () => closeAssetModal());

  assetEditSaveBtn?.addEventListener('click', async () => {
    if (!editingAssetId) return;
    const revision = assetModalRevision;
    const scopeVal = assetInputScope?.value || 'shared';
    const isChannel = scopeVal.startsWith('channel:');
    assetEditSaveBtn.disabled = true;
    try {
      await api(`/api/channels/assets/${encodeURIComponent(editingAssetId)}`, 'PATCH', {
        name: assetInputName?.value.trim() || '',
        category: assetInputCategory?.value || 'other',
        scope: isChannel ? 'channel' : scopeVal,
        channel: isChannel ? scopeVal.slice('channel:'.length) : '',
        roleKey: assetInputRole?.value.trim() || '',
        notes: assetInputNotes?.value.trim() || '',
      });
      toast('素材信息已更新');
      if (revision === assetModalRevision) closeAssetModal();
      await refreshAssets();
    } catch (error) {
      toast(error);
    } finally {
      assetEditSaveBtn.disabled = false;
    }
  });

  // Allow dropping files directly onto the assets panel without clicking "+"
  if (panelAssets) {
    let panelDragDepth = 0;
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    panelAssets.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      panelDragDepth += 1;
      panelAssets.classList.add('is-dragover');
    });
    panelAssets.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      panelAssets.classList.add('is-dragover');
    });
    panelAssets.addEventListener('dragleave', () => {
      panelDragDepth = Math.max(0, panelDragDepth - 1);
      if (panelDragDepth === 0) panelAssets.classList.remove('is-dragover');
    });
    panelAssets.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      panelDragDepth = 0;
      panelAssets.classList.remove('is-dragover');
      openAssetAddModal();
      void uploadAssetFiles(e.dataTransfer.files);
    });
  }

  assetDropzone?.addEventListener('click', () => assetFileInput?.click());
  assetDropzone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      assetFileInput?.click();
    }
  });
  assetDropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    assetDropzone.classList.add('is-dragover');
  });
  assetDropzone?.addEventListener('dragleave', () => {
    assetDropzone.classList.remove('is-dragover');
  });
  assetDropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    assetDropzone.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.length) {
      void uploadAssetFiles(e.dataTransfer.files);
    }
  });
  assetFileInput?.addEventListener('change', () => {
    if (assetFileInput.files?.length) {
      void uploadAssetFiles(assetFileInput.files);
    }
  });

  async function handleAssetClick(e) {
    const editBtn = e.target.closest('button[data-asset-edit]');
    if (editBtn) {
      const aid = editBtn.dataset.assetEdit;
      const asset = lastAssets.find(a => a.id === aid);
      if (asset) openAssetEditModal(asset);
      return;
    }

    const classifyBtn = e.target.closest('button[data-asset-classify]');
    if (classifyBtn) {
      const aid = classifyBtn.dataset.assetClassify;
      const cat = classifyBtn.dataset.cat;
      classifyBtn.disabled = true;
      try {
        await api(`/api/channels/assets/${encodeURIComponent(aid)}`, 'PATCH', { category: cat });
        toast(`已归类为：${ASSET_CATEGORY_LABELS[cat] || cat}`);
        await refreshAssets();
      } catch (error) {
        toast(error);
      } finally {
        classifyBtn.disabled = false;
      }
      return;
    }

    const delBtn = e.target.closest('button[data-asset-delete]');
    if (!delBtn) return;
    const aid = delBtn.dataset.assetDelete;
    const isManaged = delBtn.dataset.managed === '1';
    if (!await confirmAction({ title: '删除素材', body: '<p>确定要删除这条素材记录吗？</p>', confirmLabel: '删除', danger: true })) return;
    delBtn.disabled = true;
    try {
      await api(`/api/channels/assets/${encodeURIComponent(aid)}${isManaged ? '?deleteFile=1' : '?deleteFile=0'}`, 'DELETE');
      toast('素材已删除');
      await refreshAssets();
    } catch (error) {
      toast(error);
    } finally {
      delBtn.disabled = false;
    }
  }

  // `defaultSelected` holds the category the server last confirmed.
  function confirmAssetCategory(assetId, category) {
    for (const root of [assetsListEl, assetRecentImportedEl]) {
      for (const sel of root?.querySelectorAll('select[data-asset-cat-select]') || []) {
        if (sel.dataset.assetCatSelect !== assetId) continue;
        for (const option of sel.options) option.defaultSelected = option.value === category;
        sel.value = category;
      }
    }
  }

  async function handleAssetCatChange(event) {
    const sel = event.target.closest?.('select[data-asset-cat-select]');
    if (!sel) return;
    const assetId = sel.dataset.assetCatSelect;
    const category = sel.value;
    if (!assetId || !category) return;
    sel.disabled = true;
    try {
      await api(`/api/channels/assets/${encodeURIComponent(assetId)}`, 'PATCH', { category });
      confirmAssetCategory(assetId, category);
      toast(`已归类为「${ASSET_CATEGORY_LABELS[category] || category}」`);
      await refreshAssets();
    } catch (error) {
      sel.selectedIndex = Math.max(0, [...sel.options].findIndex(option => option.defaultSelected));
      toast(error);
    } finally {
      sel.disabled = false;
    }
  }

  assetsReviewEl?.addEventListener('click', (e) => void handleAssetClick(e));
  assetsListEl?.addEventListener('click', (e) => void handleAssetClick(e));
  assetsListEl?.addEventListener('change', (e) => void handleAssetCatChange(e));
  assetRecentImportedEl?.addEventListener('change', (e) => void handleAssetCatChange(e));

  return {
    refresh: refreshAssets,
    syncChannels: syncAssetChannelOptions,
    // Results still in flight belong to the previous dialog.
    invalidate() { assetRefreshRevision++; },
    focusChannel(id) {
      assetFilterTouched = true;
      if (assetFilterScope) assetFilterScope.value = `channel:${id}`;
      if (assetInputScope) assetInputScope.value = `channel:${id}`;
    },
    // Returns whether the add/edit dialog was open.
    closeDialog() {
      if (!assetAddModal || assetAddModal.classList.contains('hidden')) return false;
      closeAssetModal();
      return true;
    },
  };
}
