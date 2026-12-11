import { uploadWithProgress } from '../../modules/upload.js';
import { api } from '../../modules/api.js';
import { mountChannelDialogs } from './channel-view.js';
import { confirmAction } from '../../modules/ui.js';
import { channelAvatar } from './channel-avatar.js';
import { extractChannelProxyNodes, parseChannelProxy } from '../../../shared/policies/proxy-config.js';
export { bindChannelMount } from './channel-mount.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const PLATFORM_LABELS = {
  youtube: 'YouTube',
  bilibili: 'Bilibili',
  tiktok: 'TikTok',
  xiaohongshu: '小红书',
  x: 'X (Twitter)',
  other: '其他',
};

const KIND_LABELS = {
  api_key: 'API Key',
  oauth_json: 'OAuth JSON',
  cookie: 'Cookie',
  other: '其他凭据',
};

const ASSET_CATEGORY_LABELS = {
  character: '人物',
  bgm: 'BGM',
  sfx: '音效',
  branding: '品牌/片头',
  template: '模板/字体',
  other: '其他',
};

export function setupChannels({ $, toast }) {
  mountChannelDialogs();
  const modal = $('#channels-modal');
  const openBtn = $('#channels-open');
  const closeBtn = $('#channels-close');
  if (!modal || !openBtn) return;

  const statusNote = $('#channels-status-note');
  const keysCountEl = $('#channels-keys-count');
  const credsBadges = $('#channels-creds-badges');
  const gotoKeysBtn = $('#channels-goto-keys');
  const panelChannels = $('#channels-panel-channels');
  const panelAssets = $('#channels-panel-assets');
  const panelKeys = $('#channels-panel-keys');
  const tabBtns = Array.from(modal.querySelectorAll('.channel-platform-tab[data-tab]'));

  // Assets controls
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

  // Connect channel controls
  const connectBtn = $('#channel-connect-btn');
  const listEl = $('#channels-list');

  // Platform keys inputs
  const dropzone = $('#channel-key-dropzone');
  const keyPlatformSelect = $('#channel-key-platform');
  const keyKindSelect = $('#channel-key-kind');
  const keyNameInput = $('#channel-key-name');
  const keyValueInput = $('#channel-key-value');
  const keyFileInput = $('#channel-key-file');
  const keyExportBtn = $('#channel-key-export');
  const bundleExportBtn = $('#channel-bundle-export');
  const bundleFileInput = $('#channel-bundle-file');
  const conflictModal = $('#channel-conflict-modal');
  const conflictClose = $('#channel-conflict-close');
  const conflictProgress = $('#channel-conflict-progress');
  const conflictLabel = $('#channel-conflict-label');
  const conflictSkipBtn = $('#channel-conflict-skip');
  const conflictRenameBtn = $('#channel-conflict-rename');
  const conflictOverwriteBtn = $('#channel-conflict-overwrite');
  const conflictApplyAllWrap = $('#channel-conflict-apply-all-wrap');
  const conflictApplyAllInput = $('#channel-conflict-apply-all');
  const exportModal = $('#channel-export-modal');
  const exportClose = $('#channel-export-close');
  const exportCancelBtn = $('#channel-export-cancel');
  const exportConfirmBtn = $('#channel-export-confirm');
  const exportSelectAllWrap = $('#channel-export-select-all-wrap');
  const exportSelectAllInput = $('#channel-export-select-all');
  const exportListEl = $('#channel-export-list');
  const exportProgressEl = $('#channel-export-progress');
  const exportProgressBarEl = $('#channel-export-progress-bar');
  const keyActiveCheckbox = $('#channel-key-active');
  const keySaveBtn = $('#channel-key-save');
  const keysListEl = $('#channel-keys-list');

  let currentStatus = null;
  let statusRevision = 0;
  let activeTab = 'channels';
  let pendingFileName = '';
  let lastAssets = [];
  let assetRefreshRevision = 0;
  let assetModalRevision = 0;
  let assetUploads = Promise.resolve();
  let auditRevision = 0;
  let editingAssetId = null;
  const pollTimers = new Map();
  const expandedEpisodes = new Map(); // channelId -> episodes[]
  const expandedPlaylists = new Map(); // channelId -> playlists[]
  const expandedProxies = new Set();  // channelId

  const switchTab = (tab) => {
    activeTab = tab;
    tabBtns.forEach(btn => {
      const isCurrent = btn.dataset.tab === tab;
      btn.classList.toggle('active', isCurrent);
      btn.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
    });
    panelChannels.classList.toggle('hidden', tab !== 'channels');
    panelAssets?.classList.toggle('hidden', tab !== 'assets');
    panelKeys.classList.toggle('hidden', tab !== 'keys');
    if (tab === 'assets') void refreshAssets();
  };

  tabBtns.forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  gotoKeysBtn?.addEventListener('click', () => switchTab('keys'));

  const clearPoll = (channelId) => {
    const timer = pollTimers.get(channelId);
    if (timer) {
      clearInterval(timer);
      pollTimers.delete(channelId);
    }
  };

  const clearAllPolls = () => {
    for (const timer of pollTimers.values()) clearInterval(timer);
    pollTimers.clear();
  };

  let channelDialogRevision = 0;
  const closeModal = () => {
    channelDialogRevision++;
    statusRevision++;
    assetRefreshRevision++;
    closeExportModal();
    conflictClose?.click();
    if (assetAddModal && !assetAddModal.classList.contains('hidden')) closeAssetModal();
    modal.classList.add('hidden');
    clearAllPolls();
  };

  async function refreshStatus() {
    const revision = ++statusRevision;
    statusNote.textContent = '正在加载频道桥接状态…';
    try {
      const status = await api('/api/channels/status');
      if (revision !== statusRevision) return;
      currentStatus = status;
      render();
    } catch (error) {
      if (revision === statusRevision) statusNote.textContent = `加载失败：${error.message || error}`;
    }
  }

  function startAuthPoll(channelId) {
    clearPoll(channelId);
    let checking = false;
    const timer = setInterval(async () => {
      if (modal.classList.contains('hidden')) {
        clearPoll(channelId);
        return;
      }
      if (checking) return;
      checking = true;
      try {
        const res = await api(`/api/channels/${encodeURIComponent(channelId)}/auth`);
        if (pollTimers.get(channelId) !== timer) return;
        if (res.authJob?.status === 'done') {
          clearPoll(channelId);
          toast(`频道 ${channelId} 授权成功`);
          await refreshStatus();
        } else if (res.authJob?.status === 'error' || res.authJob?.status === 'cancelled') {
          clearPoll(channelId);
          await refreshStatus();
        } else if (res.authJob?.authUrl && !currentStatus?.channels?.find(ch =>
          (ch.channel_id || ch.id) === channelId)?.authJob?.authUrl) {
          await refreshStatus();
        }
      } catch {
        // ignore transient poll errors
      } finally {
        checking = false;
      }
    }, 1000);
    pollTimers.set(channelId, timer);
  }

  function detectAndFillKey(text, fileName = '') {
    const trimmed = String(text || '').trim();
    if (!trimmed) return;
    keyValueInput.value = trimmed;
    pendingFileName = fileName || '';
    if (fileName && !keyNameInput.value.trim()) {
      keyNameInput.value = fileName.replace(/\.(json|txt|key)$/i, '');
    }
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        keyKindSelect.value = 'oauth_json';
        if (parsed.platform && PLATFORM_LABELS[String(parsed.platform).toLowerCase()]) {
          keyPlatformSelect.value = String(parsed.platform).toLowerCase();
        } else if (parsed.installed || parsed.web || parsed.oauth_client) {
          keyPlatformSelect.value = 'youtube';
        }
        if (!keyNameInput.value.trim()) {
          if (parsed.schema_version) {
            keyNameInput.value = `${keyPlatformSelect.value} 规范凭据`;
          } else if (parsed.installed || parsed.web || parsed.oauth_client) {
            keyNameInput.value = 'YouTube OAuth Client';
          }
        }
        return;
      } catch {}
    }
    if (/^AIza[0-9A-Za-z_-]{20,}$/.test(trimmed)) {
      keyPlatformSelect.value = 'youtube';
      keyKindSelect.value = 'api_key';
      if (!keyNameInput.value.trim()) keyNameInput.value = 'YouTube Data API Key';
    }
  }

  async function handleImportedFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      detectAndFillKey(text, file.name);
      toast(`已载入文件 ${file.name}，点击“保存 Key”生效`);
    } catch (err) {
      toast(err);
    }
  }

  keyFileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    await handleImportedFile(file);
    keyFileInput.value = '';
  });

  keyExportBtn?.addEventListener('click', async () => {
    keyExportBtn.disabled = true;
    try {
      const payload = await api('/api/channels/keys/export');
      const url = URL.createObjectURL(new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: 'application/json' }));
      const link = Object.assign(document.createElement('a'), { href: url, download: 'youtube.json' });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('已导出 youtube.json');
    } catch (err) {
      toast(err);
    } finally {
      keyExportBtn.disabled = false;
    }
  });

  function resolveConflictsInteractive(conflicts) {
    return new Promise((resolve) => {
      const decisions = { keys: {}, channels: {}, assets: {}, sharedAssets: 'skip' };
      let index = 0;
      const cleanup = () => {
        conflictModal?.classList.add('hidden');
        conflictSkipBtn.onclick = null;
        conflictRenameBtn.onclick = null;
        conflictOverwriteBtn.onclick = null;
        conflictClose.onclick = null;
      };
      const record = (conflict, action) => {
        if (conflict.scope === 'key') decisions.keys[conflict.id] = action;
        else if (conflict.scope === 'shared_assets') decisions.sharedAssets = action;
        else if (conflict.scope === 'asset') decisions.assets[conflict.id] = action;
        else decisions.channels[conflict.id] = action;
      };
      const applyAction = (action) => {
        if (conflictApplyAllInput?.checked) {
          while (index < conflicts.length) record(conflicts[index++], action);
          cleanup();
          resolve(decisions);
          return;
        }
        record(conflicts[index++], action);
        next();
      };
      const next = () => {
        if (index >= conflicts.length) {
          cleanup();
          resolve(decisions);
          return;
        }
        const item = conflicts[index];
        conflictProgress.textContent = `冲突 ${index + 1} / ${conflicts.length}`;
        conflictLabel.textContent = item.label;
        if (conflictApplyAllInput) conflictApplyAllInput.checked = false;
        if (conflictApplyAllWrap) conflictApplyAllWrap.classList.toggle('hidden', index >= conflicts.length - 1);
        conflictModal?.classList.remove('hidden');
      };
      conflictSkipBtn.onclick = () => applyAction('skip');
      conflictRenameBtn.onclick = () => applyAction('rename');
      conflictOverwriteBtn.onclick = () => applyAction('overwrite');
      conflictClose.onclick = () => { cleanup(); resolve(null); };
      next();
    });
  }

  conflictModal?.querySelector('.modal-backdrop')?.addEventListener('click', () => conflictClose?.click());

  function openExportModal() {
    const channels = (currentStatus?.channels || []).filter(ch => ch && ch.status !== 'archived');
    exportListEl.innerHTML = '';
    if (!channels.length) {
      const empty = document.createElement('p');
      empty.className = 'settings-note';
      empty.style.margin = '0';
      empty.textContent = '暂无频道（仍可导出平台 Key 与全局素材）。';
      exportListEl.append(empty);
      exportSelectAllWrap?.classList.add('hidden');
    } else {
      exportSelectAllWrap?.classList.remove('hidden');
      for (const ch of channels) {
        const id = String(ch.channel_id || ch.id || '').trim();
        if (!id) continue;
        const row = document.createElement('label');
        row.className = 'checkbox-label';
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:8px;cursor:pointer';
        const info = document.createElement('span');
        info.style.cssText = 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
        info.textContent = ch.name && ch.name !== id ? `${ch.name} (${id})` : id;
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.setAttribute('role', 'switch');
        toggle.checked = true;
        toggle.dataset.channelId = id;
        toggle.dataset.channelName = String(ch.name || id).trim();
        row.append(info, toggle);
        exportListEl.append(row);
      }
    }
    const syncSelectAll = () => {
      const boxes = [...exportListEl.querySelectorAll('input[data-channel-id]')];
      const allChecked = boxes.length > 0 && boxes.every(b => b.checked);
      if (exportSelectAllInput) exportSelectAllInput.checked = allChecked;
    };
    exportListEl.onchange = syncSelectAll;
    if (exportSelectAllInput) {
      exportSelectAllInput.onchange = () => {
        const boxes = [...exportListEl.querySelectorAll('input[data-channel-id]')];
        const nextChecked = exportSelectAllInput.checked;
        boxes.forEach(b => { b.checked = nextChecked; });
      };
    }
    syncSelectAll();
    exportModal?.classList.remove('hidden');
  }

  let exportController;
  const closeExportModal = () => {
    exportController?.abort();
    exportModal?.classList.add('hidden');
  };
  exportClose?.addEventListener('click', closeExportModal);
  exportCancelBtn?.addEventListener('click', closeExportModal);
  exportModal?.querySelector('.modal-backdrop')?.addEventListener('click', closeExportModal);

  bundleExportBtn?.addEventListener('click', () => {
    if (!currentStatus) {
      toast(statusNote.textContent);
      return;
    }
    openExportModal();
  });

  const resetExportProgress = () => {
    exportProgressEl?.classList.add('hidden');
    exportProgressEl?.classList.remove('is-indeterminate');
    if (exportProgressBarEl) exportProgressBarEl.style.width = '0%';
    if (exportConfirmBtn) exportConfirmBtn.textContent = '导出';
  };

  exportConfirmBtn?.addEventListener('click', async () => {
    const boxes = [...exportListEl.querySelectorAll('input[data-channel-id]')];
    const selectedBoxes = boxes.filter(b => b.checked);
    const selectedIds = selectedBoxes.map(b => b.dataset.channelId);
    exportController = new AbortController();
    const { signal } = exportController;
    exportConfirmBtn.disabled = true;
    bundleExportBtn.disabled = true;
    bundleFileInput.disabled = true;
    exportConfirmBtn.textContent = '准备导出…';
    exportProgressEl?.classList.remove('hidden');
    exportProgressEl?.classList.add('is-indeterminate');
    try {
      const query = `?channelIds=${encodeURIComponent(selectedIds.join(','))}`;
      const url = `/api/channels/bundle/export${query}`;
      const res = await fetch(url, { method: 'HEAD', signal });
      if (!res.ok) {
        throw new Error(res.status === 413 ? '频道备份超过 ZIP 格式上限，请分批导出' : `导出检查失败 (${res.status})`);
      }
      const buildExportFilename = (selectedBoxes) => {
        const now = new Date();
        const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const clean = (s) => String(s || '').trim().replace(/[\\/:*?"<>|\r\n]+/g, '_').replace(/\s+/g, ' ');
        const trunc = (s, max) => {
          const chars = Array.from(s);
          return chars.length > max ? `${chars.slice(0, max).join('')}…` : s;
        };
        const names = selectedBoxes.map(b => clean(b.dataset.channelName || b.dataset.channelId)).filter(Boolean);
        let label = '';
        if (names.length === 1) label = trunc(names[0], 16);
        else if (names.length === 2) label = `${trunc(names[0], 8)}、${trunc(names[1], 8)}`;
        else if (names.length > 2) label = `${trunc(names[0], 10)}等${names.length}个`;
        return label ? `fox-channels-${label}-${date}.zip` : `fox-channels-${date}.zip`;
      };
      if (signal.aborted) return;
      const filename = buildExportFilename(selectedBoxes);
      const nativeDownloads = window.foxDesktop?.channelDownloads;
      const link = Object.assign(document.createElement('a'), { href: url, download: filename });
      if (nativeDownloads) {
        const id = crypto.randomUUID();
        link.href += `&downloadId=${id}`;
        exportConfirmBtn.textContent = '导出中…';
        await new Promise((resolve, reject) => {
          const cancel = () => {
            nativeDownloads.cancel(id);
            finish();
          };
          const finish = error => {
            clearTimeout(startTimeout);
            unsubscribe();
            signal.removeEventListener('abort', cancel);
            if (error) reject(error);
            else resolve();
          };
          const unsubscribe = nativeDownloads.onProgress(progress => {
            if (progress.id !== id) return;
            clearTimeout(startTimeout);
            if (progress.state === 'completed') finish();
            else if (progress.state !== 'progressing') finish(new Error('频道备份下载未完成'));
            else if (progress.total > 0) {
              const pct = Math.min(100, Math.floor(100 * progress.received / progress.total));
              exportConfirmBtn.textContent = `导出中 ${pct}%`;
              exportProgressEl?.classList.remove('is-indeterminate');
              if (exportProgressBarEl) exportProgressBarEl.style.width = `${pct}%`;
            }
          });
          const startTimeout = setTimeout(() => {
            nativeDownloads.cancel(id);
            finish(new Error('频道备份下载启动超时'));
          }, 30_000);
          signal.addEventListener('abort', cancel, { once: true });
          link.click();
        });
        if (signal.aborted) return;
        toast(`已导出 ${filename}（含凭据，请妥善保管）`);
      } else {
        link.click();
        toast(`已开始下载 ${filename}（含凭据，请妥善保管）`);
      }
      closeExportModal();
    } catch (err) {
      if (!signal.aborted) toast(err);
    } finally {
      exportController = undefined;
      exportConfirmBtn.disabled = false;
      bundleExportBtn.disabled = false;
      bundleFileInput.disabled = false;
      resetExportProgress();
    }
  });

  const bundleImportLabel = $('#channel-bundle-import-label');
  const bundleImportText = $('#channel-bundle-import-text');
  const importProgressEl = $('#channel-import-progress');
  const importProgressBarEl = $('#channel-import-progress-bar');

  const setImportProgress = (label, pct = null) => {
    if (bundleImportText) bundleImportText.textContent = label;
    importProgressEl?.classList.remove('hidden');
    if (pct == null) {
      importProgressEl?.classList.add('is-indeterminate');
    } else {
      importProgressEl?.classList.remove('is-indeterminate');
      if (importProgressBarEl) importProgressBarEl.style.width = `${pct}%`;
    }
  };

  const resetImportProgress = () => {
    importProgressEl?.classList.add('hidden');
    importProgressEl?.classList.remove('is-indeterminate');
    if (importProgressBarEl) importProgressBarEl.style.width = '0%';
    if (bundleImportText) bundleImportText.textContent = '导入全量';
    bundleImportLabel?.classList.remove('is-busy');
    if (bundleFileInput) bundleFileInput.disabled = false;
    if (bundleExportBtn) bundleExportBtn.disabled = false;
  };

  bundleFileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    bundleFileInput.value = '';
    if (!file || bundleFileInput.disabled) return;
    const revision = channelDialogRevision;
    let stagedImportUrl;
    bundleImportLabel?.classList.add('is-busy');
    bundleFileInput.disabled = true;
    if (bundleExportBtn) bundleExportBtn.disabled = true;
    setImportProgress('检查中…', null);
    try {
      const checkRes = await uploadWithProgress('/api/channels/bundle/import?dryRun=1', {
        headers: { 'Content-Type': 'application/zip' },
        body: file,
        onProgress: (pct) => setImportProgress(`检查中 ${pct}%`, pct),
        onProcessing: () => setImportProgress('检查中…', null),
      });
      const check = checkRes.data || {};
      if (!checkRes.ok) throw new Error(check.error || `导入检查失败 (${checkRes.status})`);
      if (check.uploadId) stagedImportUrl = `/api/channels/bundle/import?uploadId=${encodeURIComponent(check.uploadId)}`;
      if (revision !== channelDialogRevision) return;
      let decisions = { keys: {}, channels: {}, assets: {} };
      if (check.conflicts?.length) {
        importProgressEl?.classList.add('hidden');
        if (bundleImportText) bundleImportText.textContent = '等待确认…';
        decisions = await resolveConflictsInteractive(check.conflicts);
        if (!decisions) return;
      }
      setImportProgress('导入中…', null);
      const importUrl = stagedImportUrl || '/api/channels/bundle/import';
      const importRes = await uploadWithProgress(importUrl, {
        headers: check.uploadId
          ? { 'Content-Type': 'application/json' }
          : { 'Content-Type': 'application/zip', 'X-Channel-Decisions': encodeURIComponent(JSON.stringify(decisions)) },
        body: check.uploadId ? JSON.stringify(decisions) : file,
        onProgress: check.uploadId ? undefined : (pct) => setImportProgress(`导入中 ${pct}%`, pct),
        onProcessing: () => setImportProgress('导入中…', null),
      });
      const res = importRes.data || {};
      if (!importRes.ok) throw new Error(res.error || `导入失败 (${importRes.status})`);
      const s = res.summary || {};
      await refreshStatus();
      const fmt = (add, ov, ren, sk) => `+${add || 0}/覆${ov || 0}${ren ? `/重命名${ren}` : ''}/跳${sk || 0}`;
      toast(`导入完成：Key ${fmt(s.keysAdded, s.keysOverwritten, s.keysRenamed, s.keysSkipped)}；频道 ${fmt(s.channelsAdded, s.channelsOverwritten, s.channelsRenamed, s.channelsSkipped)}；素材 ${fmt(s.assetsAdded, s.assetsOverwritten, s.assetsRenamed, s.assetsSkipped)}`);
    } catch (err) {
      toast(err);
    } finally {
      if (stagedImportUrl) void fetch(stagedImportUrl, { method: 'DELETE' }).catch(() => {});
      resetImportProgress();
    }
  });

  keyValueInput?.addEventListener('paste', () => {
    setTimeout(() => detectAndFillKey(keyValueInput.value), 0);
  });

  if (dropzone) {
    const stop = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    ['dragenter', 'dragover'].forEach(ev => {
      dropzone.addEventListener(ev, (e) => {
        stop(e);
        dropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(ev => {
      dropzone.addEventListener(ev, (e) => {
        stop(e);
        dropzone.classList.remove('is-dragover');
      });
    });
    dropzone.addEventListener('drop', async (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        await handleImportedFile(file);
        return;
      }
      const text = e.dataTransfer?.getData('text/plain');
      if (text) detectAndFillKey(text);
    });
  }

  keySaveBtn?.addEventListener('click', async () => {
    const value = keyValueInput.value.trim();
    if (!value) {
      toast('请先粘贴 Key / JSON 内容或拖入配置文件');
      return;
    }
    keySaveBtn.disabled = true;
    try {
      await api('/api/channels/keys', 'POST', {
        platform: keyPlatformSelect.value,
        kind: keyKindSelect.value,
        name: keyNameInput.value.trim(),
        fileName: pendingFileName,
        value,
        active: keyActiveCheckbox.checked,
      });
      keyNameInput.value = '';
      keyValueInput.value = '';
      pendingFileName = '';
      toast('平台 Key 已保存');
      await refreshStatus();
    } catch (error) {
      toast(error);
    } finally {
      keySaveBtn.disabled = false;
    }
  });

  function renderKeys(platformKeys = []) {
    keysCountEl.textContent = String(platformKeys.length);
    if (!platformKeys.length) {
      keysListEl.innerHTML = '<p class="settings-note">还没有保存的平台 Key。请在上方粘贴或拖入 .json / .txt 配置文件添加。</p>';
      return;
    }
    keysListEl.innerHTML = platformKeys.map(k => {
      const platLabel = PLATFORM_LABELS[k.platform] || k.platform;
      const kindLabel = KIND_LABELS[k.kind] || k.kind;
      return `
        <div class="channel-card" data-key-id="${escapeHtml(k.id)}">
          <div class="channel-card-head">
            <div class="channel-card-info">
              <div class="channel-card-title">
                <b>${escapeHtml(k.name)}</b>
                <span class="status-badge">${escapeHtml(platLabel)}</span>
                <span class="status-badge">${escapeHtml(kindLabel)}</span>
                ${k.active ? '<span class="status-badge ok">当前启用</span>' : ''}
              </div>
              <div class="channel-card-meta platform-key-preview">
                ${escapeHtml(k.preview || '已配置')}
                ${k.fileName ? ` · 文件: ${escapeHtml(k.fileName)}` : ''}
              </div>
            </div>
            <div class="channel-card-actions">
              ${!k.active ? `<button class="compact-action" data-key-action="activate" data-id="${escapeHtml(k.id)}">启用</button>` : ''}
              <button class="compact-action" data-key-action="copy" data-id="${escapeHtml(k.id)}">复制</button>
              <button class="compact-action danger" data-key-action="delete" data-id="${escapeHtml(k.id)}">删除</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function render() {
    if (!currentStatus) return;
    const { manifest, installError, credentials, channels } = currentStatus;

    if (installError) {
      statusNote.textContent = `组件初始化异常：${installError}`;
    } else if (manifest) {
      statusNote.textContent = `已就绪 · ${manifest.name} v${manifest.version}`;
    } else {
      statusNote.textContent = '';
    }

    credsBadges.innerHTML = [
      `<span class="status-badge ${credentials?.youtubeApiKeyConfigured ? 'ok' : 'warn'}">YouTube API Key ${credentials?.youtubeApiKeyConfigured ? '已启用' : '未配置'}</span>`,
      `<span class="status-badge ${credentials?.youtubeClientSecretConfigured ? 'ok' : 'warn'}">OAuth Secret ${credentials?.youtubeClientSecretConfigured ? '已启用' : '未配置'}</span>`,
    ].join(' ');

    renderKeys(credentials?.platformKeys || []);
    syncAssetChannelOptions(channels || []);

    if (!channels || !channels.length) {
      listEl.innerHTML = '<p class="settings-note">还没有频道。新建频道并保存代理后，即可获取授权链接。</p>';
      return;
    }

    listEl.innerHTML = channels.map(ch => {
      const id = ch.channel_id || ch.id || '';
      const authJob = ch.authJob;
      const isPending = authJob?.status === 'pending';
      const episodes = expandedEpisodes.get(id);
      const playlists = expandedPlaylists.get(id);
      const proxyOpen = expandedProxies.has(id);
      const proxy = ch.proxy;
      const needsProxy = !ch.oauth_token_path && (!proxy?.configured || !proxy.enabled);
      if (isPending && !pollTimers.has(id)) startAuthPoll(id);

      return `
        <div class="channel-card" data-channel-id="${escapeHtml(id)}">
          <div class="channel-card-head">
            <div class="channel-card-info">
              <div class="channel-card-title">
                ${channelAvatar(ch, ch.name || id)}
                <b title="${escapeHtml([id, ch.youtube_channel_id !== id && ch.youtube_channel_id, ch.language].filter(Boolean).join(' · '))}">${escapeHtml(ch.name || id)}</b>
                <span class="status-badge">${escapeHtml(PLATFORM_LABELS[ch.platform] || ch.platform || 'YouTube')}</span>
                <span class="status-badge ${ch.authorized ? 'ok' : 'warn'}">${ch.status === 'archived' ? '已归档' : ch.status === 'disconnected' ? '已失联' : ch.authorized ? '已授权' : '未授权'}</span>
                ${proxy?.configured ? `<span class="status-badge ${proxy.enabled ? 'ok' : 'warn'}" title="${escapeHtml(proxy.label || '')}">代理${proxy.enabled ? '已开' : '已停'}</span>` : ''}
              </div>
            </div>
            <div class="channel-card-actions">
              <button class="compact-action" data-action="rename" data-id="${escapeHtml(id)}" ${isPending ? 'disabled' : ''}>改名</button>
              ${ch.authorized ? `<button class="compact-action" data-action="sync" data-id="${escapeHtml(id)}" title="同步往期视频">同步</button>` : ''}
              <button class="compact-action" data-action="episodes" data-id="${escapeHtml(id)}" title="查看已同步的往期视频记忆">${episodes ? '收起' : '记忆'}</button>
              ${ch.authorized ? `<button class="compact-action" data-action="playlists" data-id="${escapeHtml(id)}" title="管理频道播放列表">${playlists ? '收起列表' : '播放列表'}</button>` : ''}
              <button class="compact-action" data-action="goto-assets" data-id="${escapeHtml(id)}" title="查看该频道 IP 素材">素材</button>
              <button class="compact-action" data-action="proxy-toggle" data-id="${escapeHtml(id)}" title="配置频道代理">${needsProxy ? '先配置代理' : '代理'}</button>
              ${needsProxy || isPending ? '' : `<button class="compact-action" data-action="auth" data-id="${escapeHtml(id)}" title="${ch.authorized ? '重新进行 OAuth 授权' : '进行 OAuth 授权登录'}">${ch.authorized ? '重授' : '授权'}</button>`}
              ${ch.authorized ? `<button class="compact-action" data-action="verify" data-id="${escapeHtml(id)}">检查授权</button>` : ''}
              ${ch.status === 'archived'
                ? `<button class="compact-action danger" data-action="purge" data-id="${escapeHtml(id)}">永久清理</button>`
                : `<button class="compact-action" data-action="delete" data-id="${escapeHtml(id)}">解绑并归档</button>`}
            </div>
          </div>
          ${playlists ? `
            <div class="channel-episodes">
              <div class="channel-proxy-row" style="margin-bottom:8px">
                <input type="text" data-playlist-title="${escapeHtml(id)}" placeholder="新建播放列表标题" />
                <select data-playlist-privacy="${escapeHtml(id)}" class="channel-inline-select">
                  <option value="public">公开</option>
                  <option value="unlisted">不公开列出</option>
                  <option value="private">私享</option>
                </select>
                <button class="compact-action" data-action="playlist-create" data-id="${escapeHtml(id)}">新建</button>
                <button class="compact-action" data-action="playlist-refresh" data-id="${escapeHtml(id)}" title="从 YouTube 重新拉取播放列表并更新缓存">刷新</button>
              </div>
              ${playlists.length ? playlists.map(pl => `
                <div class="channel-episode-item">
                  <span><b>${escapeHtml(pl.title)}</b>${(pl.is_podcast || pl.podcast_status === 'enabled') ? ' <span class="playlist-kind-badge">播客</span>' : ''} · <code>${escapeHtml(pl.id)}</code> · ${pl.item_count ?? 0} 个视频</span>
                  <span style="display:inline-flex;gap:6px;flex-shrink:0">
                    <button class="compact-action" data-action="playlist-copy" data-id="${escapeHtml(id)}" data-playlist-id="${escapeHtml(pl.id)}">复制ID</button>
                    <button class="compact-action danger" data-action="playlist-delete" data-id="${escapeHtml(id)}" data-playlist-id="${escapeHtml(pl.id)}">删除</button>
                  </span>
                </div>
              `).join('') : '<p class="settings-note" style="margin:4px 0">该频道还没有播放列表。</p>'}
            </div>
          ` : ''}
          ${proxyOpen ? `
            <div class="channel-proxy-box" data-proxy-drop="${escapeHtml(id)}">
              <p class="settings-note">此代理仅用于该频道访问 YouTube，不影响 Agent 的网络。</p>
              ${proxy?.configured ? `<div class="settings-note" style="margin:0 0 6px">当前：<code>${escapeHtml(proxy.label || '已配置')}</code>（通过 sing-box 运行，失败或暂停均阻止直连）</div>` : ''}
              <textarea rows="2" data-proxy-uri="${escapeHtml(id)}" placeholder="${proxy?.configured ? '留空保留当前代理；粘贴 hy2://、ss:// 或拖入 sing-box JSON 替换（自动优先 hy2 > ss > 其他）' : '粘贴 hy2://、ss://、http(s)://、socks5:// 或拖入 sing-box JSON（自动优先 hy2 > ss > 其他）'}"></textarea>
              <input type="file" accept=".json,application/json" data-proxy-file="${escapeHtml(id)}" hidden />
              <select data-proxy-nodes="${escapeHtml(id)}" class="channel-inline-select hidden" style="margin-top:6px;width:100%" aria-label="选择代理节点"></select>
              <div class="channel-proxy-row" style="margin-top:6px">
                <button type="button" class="outline-button small" data-action="proxy-import-file" data-id="${escapeHtml(id)}">导入 JSON</button>
                <label class="checkbox-label inline-switch"><input type="checkbox" role="switch" data-proxy-enabled="${escapeHtml(id)}" ${proxy?.enabled !== false ? 'checked' : ''} /> 启用</label>
                <button class="primary-button small" data-action="proxy-save" data-id="${escapeHtml(id)}">保存代理</button>
                ${proxy?.configured ? `<button class="outline-button small" data-action="proxy-clear" data-id="${escapeHtml(id)}">清除</button>` : ''}
              </div>
            </div>
          ` : ''}
          ${isPending ? `
            <div class="channel-auth-box">
              <div><b>复制链接到浏览器完成授权</b></div>
              ${authJob.authUrl ? `<input class="channel-auth-url" aria-label="授权链接" type="text" readonly value="${escapeHtml(authJob.authUrl)}">` : '<span class="settings-note">正在生成授权链接…</span>'}
              <div class="channel-actions-row" style="margin-top:0">
                ${authJob.authUrl ? `<button class="secondary-button small" data-action="copy-auth" data-url="${escapeHtml(authJob.authUrl)}">复制授权链接</button>` : ''}
                <button class="outline-button small" data-action="cancel-auth" data-id="${escapeHtml(id)}">取消授权</button>
              </div>
            </div>
          ` : ''}
          ${authJob?.status === 'error' && authJob.error ? `<div class="form-error">${escapeHtml(authJob.error)}</div>` : ''}
          ${episodes ? `
            <div class="channel-episodes">
              <div class="channel-episodes-summary">
                <span>已同步 <b>${episodes.length}</b> 条往期视频</span>
                ${ch.youtube_channel_id ? `<span>频道 ID: <code>${escapeHtml(ch.youtube_channel_id)}</code></span>` : ''}
                ${ch.language ? `<span>语言: ${escapeHtml(ch.language)}</span>` : ''}
                ${ch.updated_at ? `<span>更新: ${escapeHtml(String(ch.updated_at).slice(0, 16).replace('T', ' '))}</span>` : ''}
              </div>
              ${episodes.length
                ? episodes.map(ep => {
                  const metaParts = [];
                  if (ep.published_at) metaParts.push(String(ep.published_at).slice(0, 10));
                  if (ep.status) metaParts.push(ep.status);
                  if (ep.views != null) metaParts.push(`${ep.views} 播放`);
                  if (ep.likes != null) metaParts.push(`${ep.likes} 赞`);
                  if (ep.comments != null) metaParts.push(`${ep.comments} 评`);
                  if (ep.youtube_video_id) metaParts.push(ep.youtube_video_id);
                  const tags = Array.isArray(ep.tags) ? ep.tags : [];
                  return `
                    <div class="channel-episode-item is-detailed">
                      <div class="channel-episode-main">
                        <b>${escapeHtml(ep.title || ep.youtube_video_id || '(无标题)')}</b>
                        ${ep.summary || ep.description ? `<div class="channel-episode-desc">${escapeHtml(String(ep.summary || ep.description).slice(0, 140))}</div>` : ''}
                        ${tags.length ? `<div class="channel-episode-tags">${tags.slice(0, 6).map(t => `<span class="status-badge">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
                      </div>
                      <span class="channel-episode-meta">${escapeHtml(metaParts.join(' · '))}</span>
                    </div>
                  `;
                }).join('')
                : '<span class="settings-note">暂无已同步的往期视频记录，请点击「同步」拉取。</span>'}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  keysListEl?.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-key-action]');
    if (!btn) return;
    const action = btn.dataset.keyAction;
    const id = btn.dataset.id;

    if (action === 'activate') {
      btn.disabled = true;
      try {
        await api(`/api/channels/keys/${encodeURIComponent(id)}/activate`, 'POST');
        toast('已切换当前启用的平台 Key');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'copy') {
      btn.disabled = true;
      try {
        const res = await api(`/api/channels/keys/${encodeURIComponent(id)}/reveal`);
        await navigator.clipboard.writeText(res.value || '');
        toast('已复制到剪贴板');
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'delete') {
      btn.disabled = true;
      try {
        await api(`/api/channels/keys/${encodeURIComponent(id)}`, 'DELETE');
        toast('平台 Key 已删除');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
    }
  });

  connectBtn?.addEventListener('click', async () => {
    const name = await confirmAction({
      title: '新建频道',
      confirmLabel: '创建并配置代理',
      body: '<p>创建本地频道后，先保存并启用代理，再进行首次授权。</p><label>频道名称 <input type="text" data-channel-name></label>',
      collect: modal => modal.querySelector('[data-channel-name]').value.trim(),
    });
    if (name === false) return;
    if (!name) { toast('请输入频道名称'); return; }
    connectBtn.disabled = true;
    try {
      const { id: channelId } = await api('/api/channels', 'POST', { name });
      expandedProxies.add(channelId);
      await refreshStatus();
      listEl.querySelector(`textarea[data-proxy-uri="${CSS.escape(channelId)}"]`)?.focus();
    } catch (error) {
      toast(error);
    } finally {
      connectBtn.disabled = false;
    }
  });

  listEl?.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;

    if (action === 'rename') {
      const endpoint = `/api/channels/${encodeURIComponent(id)}`;
      btn.disabled = true;
      try {
        const channel = currentStatus?.channels?.find(ch => (ch.channel_id || ch.id) === id);
        const result = await confirmAction({
          title: '修改频道名称',
          confirmLabel: '保存',
          body: `<div class="channel-rename-heading">
            <label for="channel-rename-input">频道名称</label>
            ${channel?.authorized ? '<button type="button" class="compact-action" data-confirm-choice="sync-name" title="用 YouTube 上的频道名更新本地名称">同步频道名</button>' : ''}
          </div><input id="channel-rename-input" type="text" value="${escapeHtml(channel?.name || id)}">`,
          collect: modal => ({ name: modal.querySelector('#channel-rename-input').value.trim() }),
        });
        if (result === false) return;
        if (result === 'sync-name') {
          const synced = await api(`${endpoint}/sync-name`, 'POST');
          toast(synced.status === 'active' ? `频道名已同步：${synced.name}` : '频道已失联，请重新授权');
        } else {
          if (!result.name) { toast('请输入频道名称'); return; }
          await api(endpoint, 'PATCH', { name: result.name });
          toast('频道名称已更新');
        }
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'copy-auth') {
      try {
        await navigator.clipboard.writeText(btn.dataset.url || '');
        toast('授权链接已复制');
      } catch {
        toast('复制失败，请在授权链接框中手动复制');
      }
      return;
    }

    if (action === 'proxy-toggle') {
      if (expandedProxies.has(id)) expandedProxies.delete(id);
      else expandedProxies.add(id);
      render();
      return;
    }

    if (action === 'proxy-import-file') {
      const card = btn.closest('.channel-card');
      card?.querySelector(`input[data-proxy-file="${CSS.escape(id)}"]`)?.click();
      return;
    }

    if (action === 'proxy-save') {
      const card = btn.closest('.channel-card');
      const rawInput = card?.querySelector(`textarea[data-proxy-uri="${CSS.escape(id)}"]`)?.value?.trim() || '';
      const enabled = Boolean(card?.querySelector(`input[data-proxy-enabled="${CSS.escape(id)}"]`)?.checked);
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '校验中…';
      try {
        const payload = { enabled };
        if (rawInput) {
          payload.uri = JSON.stringify(parseChannelProxy(rawInput));
        }
        await api(`/api/channels/${encodeURIComponent(id)}/proxy`, 'PUT', payload);
        toast(rawInput ? '频道代理已通过 sing-box 校验并保存' : '频道代理状态已更新');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
      return;
    }

    if (action === 'proxy-clear') {
      if (!await confirmAction({ title: '清除频道代理', confirmLabel: '清除并改为直连',
        body: '<p>清除后，该频道的 YouTube 请求会改为直连。只想暂时停用时，请关闭「启用」并保存。</p>' })) return;
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/proxy`, 'PUT', { clear: true });
        toast('频道代理已清除');
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'auth') {
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/auth`, 'POST');
        startAuthPoll(id);
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'cancel-auth') {
      clearPoll(id);
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/auth`, 'DELETE');
        toast('已取消授权');
        await refreshStatus();
      } catch (error) {
        toast(error);
      }
      return;
    }

    if (action === 'sync') {
      const oldText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '同步中…';
      try {
        const res = await api(`/api/channels/${encodeURIComponent(id)}/sync`, 'POST', { maxResults: 50 });
        const count = Array.isArray(res) ? res.length : null;
        toast(count === 0 ? '没有新内容（10 分钟内同步过会跳过）'
          : count ? `同步完成，共获取 ${count} 条视频记忆` : '频道往期视频同步完成');
        if (expandedEpisodes.has(id)) {
          const eps = await api(`/api/channels/${encodeURIComponent(id)}/episodes?limit=30`);
          expandedEpisodes.set(id, Array.isArray(eps) ? eps : []);
        }
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
        btn.textContent = oldText;
      }
      return;
    }

    if (action === 'verify') {
      btn.disabled = true;
      try {
        const result = await api(`/api/channels/${encodeURIComponent(id)}/verify`, 'POST');
        toast(result.status === 'active' ? '频道授权有效' : '频道已失联，请重新授权');
      } catch (error) {
        toast(error);
      } finally {
        await refreshStatus();
        btn.disabled = false;
      }
      return;
    }

    if (action === 'purge') {
      await runAssetMaintenance(btn, async () => {
        const endpoint = `/api/channels/${encodeURIComponent(id)}/purge`;
        const plan = await api(endpoint);
        const history = Object.values(plan.history).reduce((total, count) => total + count, 0);
        if (!await confirmAction({ title: '永久清理频道', confirmLabel: '永久清理', danger: true, body:
          `<p>${escapeHtml(id)} 将删除 ${history} 条历史记录、${plan.assets.length} 条素材登记和 ${plan.files.length} 份托管副本。</p>${cleanupFiles(plan.files)}` })) return;
        const result = await api(endpoint, 'POST', { confirmation: plan.confirmation });
        reportCleanup(result);
        await refreshStatus();
        if (activeTab === 'assets') await refreshAssets();
      });
      return;
    }

    if (action === 'delete') {
      if (!await confirmAction({ title: '解绑并归档频道', confirmLabel: '解绑并归档',
        body: '<p>本地历史和素材文件会保留，频道专属素材将进入待认领。</p>' })) return;
      clearPoll(id);
      btn.disabled = true;
      try {
        const result = await api(`/api/channels/${encodeURIComponent(id)}`, 'DELETE');
        expandedPlaylists.delete(id);
        expandedProxies.delete(id);
        toast(`频道已归档，${result.unassigned_assets || 0} 项素材待认领。${result.warnings?.length ? '有凭据文件未能清理。' : ''}`);
        await refreshStatus();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'episodes') {
      if (expandedEpisodes.has(id)) {
        expandedEpisodes.delete(id);
        render();
        return;
      }
      btn.disabled = true;
      try {
        const eps = await api(`/api/channels/${encodeURIComponent(id)}/episodes?limit=30`);
        expandedEpisodes.set(id, Array.isArray(eps) ? eps : []);
        render();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'playlists') {
      if (expandedPlaylists.has(id)) {
        expandedPlaylists.delete(id);
        render();
        return;
      }
      btn.disabled = true;
      try {
        const res = await api(`/api/channels/${encodeURIComponent(id)}/playlists`);
        expandedPlaylists.set(id, Array.isArray(res?.playlists) ? res.playlists : []);
        render();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'playlist-refresh') {
      btn.disabled = true;
      try {
        const res = await api(`/api/channels/${encodeURIComponent(id)}/playlists?refresh=1`);
        expandedPlaylists.set(id, Array.isArray(res?.playlists) ? res.playlists : []);
        window.dispatchEvent(new CustomEvent('fox:channels-updated'));
        toast('播放列表已刷新并缓存');
        render();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'playlist-create') {
      const titleInput = listEl.querySelector(`input[data-playlist-title="${CSS.escape(id)}"]`);
      const privacySelect = listEl.querySelector(`select[data-playlist-privacy="${CSS.escape(id)}"]`);
      const title = titleInput?.value.trim() || '';
      if (!title) {
        toast('请输入播放列表标题');
        return;
      }
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/playlists`, 'POST', {
          title,
          privacy: privacySelect?.value || 'public',
        });
        toast(`已创建播放列表：${title}`);
        const res = await api(`/api/channels/${encodeURIComponent(id)}/playlists`);
        expandedPlaylists.set(id, Array.isArray(res?.playlists) ? res.playlists : []);
        window.dispatchEvent(new CustomEvent('fox:channels-updated'));
        render();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'playlist-copy') {
      const pid = btn.dataset.playlistId || '';
      if (pid) {
        await navigator.clipboard?.writeText(pid).catch(() => {});
        toast(`已复制播放列表 ID：${pid}`);
      }
      return;
    }

    if (action === 'playlist-delete') {
      const pid = btn.dataset.playlistId || '';
      if (!pid || !confirm('确定要删除该 YouTube 播放列表吗？')) return;
      btn.disabled = true;
      try {
        await api(`/api/channels/${encodeURIComponent(id)}/playlists/${encodeURIComponent(pid)}`, 'DELETE');
        toast('播放列表已删除');
        const res = await api(`/api/channels/${encodeURIComponent(id)}/playlists`);
        expandedPlaylists.set(id, Array.isArray(res?.playlists) ? res.playlists : []);
        window.dispatchEvent(new CustomEvent('fox:channels-updated'));
        render();
      } catch (error) {
        toast(error);
      } finally {
        btn.disabled = false;
      }
      return;
    }

    if (action === 'goto-assets') {
      assetFilterTouched = true;
      if (assetFilterScope) assetFilterScope.value = `channel:${id}`;
      if (assetInputScope) assetInputScope.value = `channel:${id}`;
      switchTab('assets');
      return;
    }
  });

  let assetFilterTouched = false;

  function syncAssetChannelOptions(channels = []) {
    if (!assetFilterScope || !assetInputScope) return;
    const prevFilter = assetFilterScope.value || '';
    const prevInput = assetInputScope.value || 'shared';

    const channelOpts = channels.map(ch => {
      const cid = ch.channel_id || ch.id || '';
      const label = ch.name ? `${ch.name} (${cid})` : cid;
      return `<option value="channel:${escapeHtml(cid)}">${escapeHtml(label)}</option>`;
    }).join('');

    const activeChannels = channels.filter(ch => ch.status !== 'archived');
    const activeChannelOpts = activeChannels.map(ch => {
      const id = ch.channel_id || ch.id;
      return `<option value="channel:${escapeHtml(id)}">${escapeHtml(ch.name || id)}</option>`;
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

  function cleanupFiles(files) {
    return files.length ? `<ul>${files.map(file => `<li>${escapeHtml(file.path)}</li>`).join('')}</ul>` : '';
  }

  function reportCleanup(result) {
    const warnings = (result.warnings?.length || 0) + (result.token_warnings?.length || 0);
    toast(`已清理 ${result.removed?.length || 0} 份托管副本。${warnings ? `有 ${warnings} 项文件未能清理。` : ''}`);
  }

  async function runAssetMaintenance(button, operation) {
    button.disabled = true;
    try { await operation(); }
    catch (error) { toast(error); }
    finally { button.disabled = false; }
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
      ].map(text => `<li>${escapeHtml(text)}</li>`).join('');
      const channels = currentStatus?.channels || [];
      const old = transferSource.value;
      const sources = new Set([...audit.orphans.map(item => item.channel_id), ...audit.unassigned.map(item => item.former_channel_id),
        ...channels.map(ch => ch.channel_id || ch.id)].filter(Boolean));
      transferSource.innerHTML = [...sources].map(id => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`).join('');
      if (sources.has(old)) transferSource.value = old;
      transferTarget.innerHTML = '<option value="">待认领</option><option value="shared">转为共享</option>' + channels.filter(ch => ch.status !== 'archived').map(ch => {
        const id = ch.channel_id || ch.id;
        return `<option value="channel:${escapeHtml(id)}">${escapeHtml(ch.name || id)}</option>`;
      }).join('');
      transferControls.classList.toggle('hidden', sources.size === 0);
    } catch (error) {
      if (revision === auditRevision) auditStatus.textContent = `巡检失败：${error.message || error}`;
    }
  }

  $('#asset-audit')?.addEventListener('click', () => void refreshAudit());
  $('#asset-transfer')?.addEventListener('click', event => void runAssetMaintenance(event.currentTarget, async () => {
    const source = transferSource.value;
    const destination = transferTarget.value;
    if (!source || destination === `channel:${source}`) throw new Error('请选择其他归属');
    const label = transferTarget.selectedOptions[0].textContent;
    if (!await confirmAction({ title: '批量调整素材归属', confirmLabel: '应用归属', body:
      `<p>将 ${escapeHtml(source)} 的专属及待认领素材调整为「${escapeHtml(label)}」。</p>` })) return;
    const result = await api(`/api/channels/${encodeURIComponent(source)}/transfer-assets`, 'POST', {
      target: destination.startsWith('channel:') ? destination.slice(8) : '',
      shared: destination === 'shared',
    });
    toast(`已更新 ${result.updated} 项素材归属。`);
    await Promise.all([refreshAudit(), refreshAssets()]);
  }));
  $('#asset-cleanup')?.addEventListener('click', event => void runAssetMaintenance(event.currentTarget, async () => {
    const endpoint = '/api/channels/assets/cleanup';
    const plan = await api(endpoint);
    if (!plan.files.length) { toast('没有可清理的托管副本'); return; }
    if (!await confirmAction({ title: '清理无引用托管副本', confirmLabel: '永久清理', danger: true,
      body: `<p>将永久清理 ${plan.files.length} 份无引用托管副本。</p>${cleanupFiles(plan.files)}` })) return;
    reportCleanup(await api(endpoint, 'POST', { confirmation: plan.confirmation }));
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
      if (revision === assetRefreshRevision) assetsListEl.innerHTML = `<p class="settings-note">加载失败：${escapeHtml(error.message || error)}</p>`;
    }
  }

  const assetsTreeEl = document.getElementById('channel-assets-tree');
  const assetsTreeCountEl = document.getElementById('channel-assets-tree-count');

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
              <span class="asset-tree-name">📁 ${escapeHtml(node.name)}</span>
              <span class="asset-tree-meta">${count} 项</span>
              <button type="button" class="asset-tree-open-btn" data-open-rel="${escapeHtml(node.relPath)}" title="在文件管理器中打开">打开</button>
            </summary>
            <div class="asset-tree-children">${renderAssetTreeNodes(node.children || [], depth + 1)}</div>
          </details>
        `;
      }
      const url = `/api/channels/assets/tree-file?path=${encodeURIComponent(node.relPath)}`;
      const icon = /^(text\/|application\/json)/.test(node.mime) ? '📄' : (ASSET_IMG_EXT_RE.test(node.name) ? '🖼️' : (ASSET_VID_EXT_RE.test(node.name) ? '🎬' : (ASSET_AUD_EXT_RE.test(node.name) ? '🎵' : '📎')));
      return `
        <a class="asset-tree-file" href="${url}" target="_blank" rel="noopener" title="${escapeHtml(node.relPath)}">
          <span class="asset-tree-name">${icon} ${escapeHtml(node.name)}</span>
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
          const ch = (currentStatus?.channels || []).find((c) => c.channel_id === root.channelId);
          if (ch?.name) title = `${ch.name} (${root.channelId})`;
        }
        return `
          <div class="asset-tree-root">
            <div class="asset-tree-root-head">
              <b>${escapeHtml(title)}</b>
              <button type="button" class="asset-tree-open-btn" data-open-rel="${escapeHtml(root.relPath)}" title="在文件管理器中打开">打开目录</button>
            </div>
            <div class="asset-tree-children">${renderAssetTreeNodes(root.children || [], 0)}</div>
          </div>
        `;
      }).join('');
    } catch (error) {
      if (revision === assetRefreshRevision) {
        assetsTreeEl.innerHTML = `<div class="asset-tree-empty">目录扫描失败：${escapeHtml(error.message || error)}</div>`;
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
  const assetRecentImportedEl = document.getElementById('asset-recent-imported');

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
      return `<div class="asset-card-placeholder"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#play"></use></svg><span>${escapeHtml(ext || 'AUDIO')}</span></div>`;
    }
    return `<div class="asset-card-placeholder"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#paperclip"></use></svg><span>${escapeHtml(ext || 'FILE')}</span></div>`;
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
              <div class="asset-review-row" data-asset-id="${escapeHtml(a.id)}">
                <div class="asset-review-name">
                  ${renderAssetThumb(a, true)}
                  <b>${escapeHtml(a.name)}</b>
                  <span class="status-badge">${a.scope === 'shared' ? '全局共享' : `频道: ${escapeHtml(a.channel_id)}`}</span>
                </div>
                <div class="asset-review-cats">
                  ${ASSET_QUICK_CATS.map(([cat, label]) => `
                    <button type="button" class="compact-action" data-asset-classify="${escapeHtml(a.id)}" data-cat="${cat}">${label}</button>
                  `).join('')}
                  <button type="button" class="compact-action danger" data-asset-delete="${escapeHtml(a.id)}" data-managed="${a.storage_mode === 'managed' ? '1' : '0'}">删除</button>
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
            : (currentStatus?.channels?.find(c => c.channel_id === a.channel_id)?.name || a.channel_id || '频道');
      const tip = [a.name, a.role_key ? `槽位: ${a.role_key}` : '', a.notes || ''].filter(Boolean).join(' · ');
      return `
        <div class="asset-card" data-asset-id="${escapeHtml(a.id)}">
          <div class="asset-card-preview">
            ${renderAssetCardPreview(a)}
            ${!a.exists ? '<span class="asset-thumb-badge" style="left:4px;right:auto;background:rgba(210,153,34,0.85)">缺失</span>' : ''}
            <div class="asset-card-actions">
              <button type="button" class="asset-card-action-btn" data-asset-edit="${escapeHtml(a.id)}" title="编辑素材" aria-label="编辑素材">
                <svg class="lucide" aria-hidden="true"><use href="/icons.svg#pencil"></use></svg>
              </button>
              <button type="button" class="asset-card-action-btn is-danger" data-asset-delete="${escapeHtml(a.id)}" data-managed="${a.storage_mode === 'managed' ? '1' : '0'}" title="删除素材" aria-label="删除素材">
                <svg class="lucide" aria-hidden="true"><use href="/icons.svg#trash-2"></use></svg>
              </button>
            </div>
          </div>
          <div class="asset-card-body">
            <div class="asset-card-name" title="${escapeHtml(tip)}">${escapeHtml(a.name)}</div>
            <div class="asset-card-controls">
              <select class="asset-cat-select" data-asset-cat-select="${escapeHtml(a.id)}" title="调整素材分类">
                ${renderAssetCatOptions(a.category)}
              </select>
              <span class="asset-card-scope" title="${escapeHtml(scopeText)}">${escapeHtml(scopeText)}</span>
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
        <div class="asset-recent-row" data-asset-id="${escapeHtml(a.id)}">
          <div class="asset-recent-name">
            ${renderAssetThumb(a, true)}
            <span title="${escapeHtml(a.name)}">${escapeHtml(a.name)}</span>
          </div>
          <select class="asset-cat-select" data-asset-cat-select="${escapeHtml(a.id)}" title="调整素材分类">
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
    if (!confirm('确定要删除这条素材记录吗？')) return;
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

  function applyChannelProxyJson(box, content) {
    const id = box?.dataset?.proxyDrop;
    if (!id) return;
    const nodes = extractChannelProxyNodes(content);
    const select = box.querySelector(`select[data-proxy-nodes="${CSS.escape(id)}"]`);
    const textarea = box.querySelector(`textarea[data-proxy-uri="${CSS.escape(id)}"]`);
    if (select) {
      select.innerHTML = nodes.map((n, i) => `<option value="${escapeHtml(n.value)}"${i === 0 ? ' selected' : ''}>${escapeHtml(n.name)}</option>`).join('');
      select.classList.toggle('hidden', nodes.length < 2);
    }
    if (textarea) textarea.value = nodes[0].value;
    toast(`已自动选中：${nodes[0].name}`);
  }

  listEl?.addEventListener('dragover', (e) => {
    const box = e.target.closest?.('[data-proxy-drop]');
    if (!box) return;
    e.preventDefault();
    box.classList.add('is-dragging');
  });
  listEl?.addEventListener('dragleave', (e) => {
    const box = e.target.closest?.('[data-proxy-drop]');
    if (!box || box.contains(e.relatedTarget)) return;
    box.classList.remove('is-dragging');
  });
  listEl?.addEventListener('drop', async (e) => {
    const box = e.target.closest?.('[data-proxy-drop]');
    if (!box) return;
    e.preventDefault();
    box.classList.remove('is-dragging');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    try {
      if (file.size > 900000) throw new Error('JSON 文件过大');
      applyChannelProxyJson(box, await file.text());
    } catch (error) {
      toast(error);
    }
  });
  listEl?.addEventListener('paste', (e) => {
    const textarea = e.target.closest?.('textarea[data-proxy-uri]');
    if (!textarea) return;
    const content = e.clipboardData?.getData('text')?.trim() || '';
    if (content.startsWith('{') || content.startsWith('[')) {
      e.preventDefault();
      try {
        applyChannelProxyJson(textarea.closest('[data-proxy-drop]'), content);
      } catch (error) {
        toast(error);
      }
    }
  });
  listEl?.addEventListener('change', async (e) => {
    const fileInput = e.target.closest?.('input[data-proxy-file]');
    if (fileInput) {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      try {
        if (file.size > 900000) throw new Error('JSON 文件过大');
        applyChannelProxyJson(fileInput.closest('[data-proxy-drop]'), await file.text());
      } catch (error) {
        toast(error);
      }
      return;
    }
    const nodeSelect = e.target.closest?.('select[data-proxy-nodes]');
    if (nodeSelect) {
      const box = nodeSelect.closest('[data-proxy-drop]');
      const id = box?.dataset?.proxyDrop;
      const textarea = id ? box.querySelector(`textarea[data-proxy-uri="${CSS.escape(id)}"]`) : null;
      if (textarea) textarea.value = nodeSelect.value;
    }
  });

  async function handleAssetCatChange(event) {
    const sel = event.target.closest?.('select[data-asset-cat-select]');
    if (!sel) return;
    const assetId = sel.dataset.assetCatSelect;
    const category = sel.value;
    if (!assetId || !category) return;
    sel.disabled = true;
    try {
      await api(`/api/channels/assets/${encodeURIComponent(assetId)}`, 'PATCH', { category });
      toast(`已归类为「${ASSET_CATEGORY_LABELS[category] || category}」`);
      await refreshAssets();
    } catch (error) {
      toast(error);
    } finally {
      sel.disabled = false;
    }
  }

  assetsReviewEl?.addEventListener('click', (e) => void handleAssetClick(e));
  assetsListEl?.addEventListener('click', (e) => void handleAssetClick(e));
  assetsListEl?.addEventListener('change', (e) => void handleAssetCatChange(e));
  assetRecentImportedEl?.addEventListener('change', (e) => void handleAssetCatChange(e));

  openBtn.addEventListener('click', () => {
    currentStatus = null;
    modal.classList.remove('hidden');
    refreshStatus();
  });
  window.addEventListener('fox:video-tools-changed', ({ detail }) => {
    if (detail.enabled) return;
    closeModal();
  });
  closeBtn.onclick = closeModal;
  modal.querySelector('.modal-backdrop').onclick = closeModal;
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || modal.classList.contains('hidden')) return;
    if (exportModal && !exportModal.classList.contains('hidden')) closeExportModal();
    else if (conflictModal && !conflictModal.classList.contains('hidden')) conflictClose?.click();
    else if (assetAddModal && !assetAddModal.classList.contains('hidden')) closeAssetModal();
    else closeModal();
  });
}
