import { uploadWithProgress } from '../../modules/upload.js';

export function bindChannelBundleUi({ $, toast, getStatus, getStatusNote, getDialogRevision, refreshStatus }) {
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
  const bundleImportLabel = $('#channel-bundle-import-label');
  const bundleImportText = $('#channel-bundle-import-text');
  const importProgressEl = $('#channel-import-progress');
  const importProgressBarEl = $('#channel-import-progress-bar');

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
    const channels = (getStatus()?.channels || []).filter(ch => ch && ch.status !== 'archived');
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
    if (!getStatus()) {
      toast(getStatusNote());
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
      const buildExportFilename = (items) => {
        const now = new Date();
        const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const clean = (s) => String(s || '').trim().replace(/[\\/:*?"<>|\r\n]+/g, '_').replace(/\s+/g, ' ');
        const trunc = (s, max) => {
          const chars = Array.from(s);
          return chars.length > max ? `${chars.slice(0, max).join('')}…` : s;
        };
        const names = items.map(b => clean(b.dataset.channelName || b.dataset.channelId)).filter(Boolean);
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
    const revision = getDialogRevision();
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
      if (revision !== getDialogRevision()) return;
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

  return {
    closeAll() {
      closeExportModal();
      conflictClose?.click();
    },
    dismissTopSubDialog() {
      if (exportModal && !exportModal.classList.contains('hidden')) {
        closeExportModal();
        return true;
      }
      if (conflictModal && !conflictModal.classList.contains('hidden')) {
        conflictClose?.click();
        return true;
      }
      return false;
    },
  };
}
