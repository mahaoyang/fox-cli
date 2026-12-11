import { captureNotificationScope, notificationIsCurrent } from './notifications.js';
import { initAppUpdate } from './app-update.js';
import { settingSwitches } from './setting-schema.js';
import { templateModels } from './template-models.js';
import { providerFor } from '../../shared/policies/providers.js';
import { loadingRegion, reconcileRows } from './loading.js';
import { $, esc, confirmAction, toast } from './ui.js';
import { api } from './api.js';
import { cleanupItems, runCleanup } from './cleanup.js';
import { browserPreference, rememberBrowserPreference } from './preferences.js';

function versionAction(current, target) {
  const order = target.localeCompare(current || '', undefined, { numeric: true });
  return order === 0 ? '重装' : order < 0 ? '回退' : '升级';
}

function runtimeOptions(runtime, selected) {
  const validated = runtime.validated || [], user = runtime.user || [];
  // Retention uses update order; presentation always uses version order.
  return [...runtime.versions]
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
    .map(({ version }) => {
      const labels = [validated.includes(version) ? '已校验' : '非程序校验版'];
      if (user.includes(version)) labels.push(version === user[0] ? '用户更新' : '用户更新历史');
      if (version === runtime.current) labels.push('当前');
      return `<option value="${esc(version)}" ${selected === version ? 'selected' : ''}>${esc(version)} · ${labels.join(' · ')}</option>`;
    }).join('');
}

export function initSettings({ onProfilesImported = () => {} } = {}) {
  initAppUpdate();
  function settingsNotice(value, options, scope = value?.notificationScope) {
    if (!notificationIsCurrent(scope)) return;
    toast(value, options);
  }
  const transferButtons = ['#profiles-import', '#profiles-export'];
  const transferProgressEl = $('#profiles-transfer-progress');
  const transferProgressBarEl = $('#profiles-transfer-progress-bar');
  let transferInProgress = false;
  const transferBusy = busy => { transferInProgress = busy; transferButtons.forEach(id => $(id).disabled = busy); };
  const setTransferProgress = (pct = null) => {
    transferProgressEl?.classList.remove('hidden');
    if (pct == null) {
      transferProgressEl?.classList.add('is-indeterminate');
    } else {
      transferProgressEl?.classList.remove('is-indeterminate');
      if (transferProgressBarEl) transferProgressBarEl.style.width = `${pct}%`;
    }
  };
  const resetTransferProgress = () => {
    transferProgressEl?.classList.add('hidden');
    transferProgressEl?.classList.remove('is-indeterminate');
    if (transferProgressBarEl) transferProgressBarEl.style.width = '0%';
  };
  const uploadTransferWithProgress = (url, { body, contentType, onProgress, onProcessing }) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    if (contentType) xhr.setRequestHeader('Content-Type', contentType);
    let lastPct = -1;
    xhr.upload.onprogress = ev => {
      if (!ev.lengthComputable || ev.total <= 0) return;
      const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
      if (pct !== lastPct) { lastPct = pct; onProgress?.(pct); }
    };
    xhr.upload.onload = () => onProcessing?.();
    xhr.onerror = () => reject(new Error('网络错误，导入请求失败'));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
    };
    xhr.send(body);
  });
  $('#profiles-export').onclick = async () => {
    const btn = $('#profiles-export');
    const idleLabel = btn.textContent;
    transferBusy(true);
    btn.textContent = '打包中…';
    setTransferProgress(null);
    try {
      const res = await fetch('/api/profile-transfer?format=zip');
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `导出失败 (${res.status})`);
      }
      const total = Number(res.headers.get('content-length') || 0);
      let blob;
      if (res.body?.getReader && total > 0) {
        const reader = res.body.getReader();
        const chunks = [];
        let received = 0;
        let lastPct = -1;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.byteLength;
          const pct = Math.min(100, Math.round((received / total) * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            btn.textContent = `导出中 ${pct}%`;
            setTransferProgress(pct);
          }
        }
        blob = new Blob(chunks, { type: 'application/zip' });
      } else {
        blob = await res.blob();
        setTransferProgress(100);
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = `Fox-CLI-config-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) { settingsNotice(error); }
    finally { btn.textContent = idleLabel; resetTransferProgress(); transferBusy(false); }
  };
  $('#profiles-import').onclick = () => $('#profiles-import-file').click();
  async function importProfilesFile(file) {
    if (!file || transferInProgress) return;
    const feedbackScope = captureNotificationScope();
    const btn = $('#profiles-import');
    const idleLabel = btn.textContent;
    transferBusy(true);
    btn.textContent = '导入中…';
    setTransferProgress(null);
    try {
      if (file.size > 20000000) throw new Error('配置文件不能超过 20 MB');
      let result;
      if (/\.zip$/i.test(file.name) || file.type === 'application/zip') {
        const res = await uploadTransferWithProgress('/api/profile-transfer', {
          contentType: 'application/zip',
          body: file,
          onProgress: pct => { btn.textContent = `导入中 ${pct}%`; setTransferProgress(pct); },
          onProcessing: () => { btn.textContent = '导入中…'; setTransferProgress(null); },
        });
        if (!res.ok) throw new Error(res.data?.error || `导入失败 (${res.status})`);
        result = res.data;
      } else {
        const text = await file.text();
        JSON.parse(text);
        const res = await uploadTransferWithProgress('/api/profile-transfer', {
          contentType: 'application/json',
          body: text,
          onProgress: pct => { btn.textContent = `导入中 ${pct}%`; setTransferProgress(pct); },
          onProcessing: () => { btn.textContent = '导入中…'; setTransferProgress(null); },
        });
        if (!res.ok) throw new Error(res.data?.error || `导入失败 (${res.status})`);
        result = res.data;
      }
      if (result.imported) await onProfilesImported();
      const failed = result.failures || [];
      const details = failed.slice(0, 3).map(item => `${item.name || item.provider || '配置'}：${item.error}`).join('；');
      const more = failed.length > 3 ? `；另有 ${failed.length - 3} 个失败` : '';
      const cloudPart = result.cloudImported ? `，${result.cloudImported} 项云厂商 Key` : '';
      settingsNotice(failed.length ? `已导入 ${result.imported} 个配置${cloudPart}，${failed.length} 个失败${details ? `：${details}` : ''}${more}` : `已导入 ${result.imported} 个配置${cloudPart}`, undefined, feedbackScope);
    } catch (error) { settingsNotice(error); }
    finally { btn.textContent = idleLabel; resetTransferProgress(); transferBusy(false); }
  }
  $('#profiles-import-file').onchange = event => {
    const file = event.target.files[0]; event.target.value = '';
    void importProfilesFile(file);
  };
  const transferZone = $('#profiles-transfer');
  transferZone.addEventListener('dragover', event => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = transferInProgress ? 'none' : 'copy';
    if (!transferInProgress) transferZone.classList.add('drag-active');
  });
  transferZone.addEventListener('dragleave', event => {
    if (!transferZone.contains(event.relatedTarget)) transferZone.classList.remove('drag-active');
  });
  transferZone.addEventListener('drop', event => {
    event.preventDefault(); event.stopPropagation(); transferZone.classList.remove('drag-active');
    if (transferInProgress) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length !== 1) return settingsNotice('请一次拖入一个 ZIP 或 JSON 配置文件');
    const entry = event.dataTransfer.items[0]?.webkitGetAsEntry?.();
    if (entry?.isDirectory || !/\.(zip|json)$/i.test(files[0].name)) return settingsNotice('请拖入导出的 ZIP 或 JSON 配置文件');
    void importProfilesFile(files[0]);
  });

  async function desktopRuntime() {
    if (window.foxDesktop?.platform !== 'win32' || !window.foxDesktop?.runtime) return;
    try {
      const info = await window.foxDesktop.runtime();
      if (!info.supported) return;
      $('#desktop-runtime').classList.remove('hidden');
      $('#desktop-mode').value = info.mode;
      $('#desktop-mode option[value=wsl]').disabled = !info.distros.length;
      $('#desktop-distro').innerHTML = info.distros.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
      $('#desktop-distro').value = info.distro || '';
      const update = () => { $('#desktop-distro').classList.toggle('hidden', $('#desktop-mode').value !== 'wsl'); };
      $('#desktop-mode').onchange = update; update();
      $('#desktop-runtime-current').textContent = info.mode === 'wsl' ? `WSL · ${info.distro}` : 'Windows';
      $('#desktop-runtime-note').textContent = (info.notice ? info.notice + ' ' : '') + '首次优先 WSL；不可用时使用 Windows。切换不迁移数据。';
      $('#desktop-runtime-save').onclick = async () => { try { await window.foxDesktop.setRuntime({ mode: $('#desktop-mode').value, distro: $('#desktop-distro').value }); } catch(e) { settingsNotice(e); } };
    } catch(e) { settingsNotice(e); }
  }
  function desktopAppearance() {
    const info = window.foxDesktop?.appearance;
    if (!info?.supported || typeof window.foxApplyAppearance !== 'function') return;
    $('#desktop-appearance').classList.remove('hidden');
    const materialEl = $('#desktop-material');
    const opacityEl = $('#desktop-opacity');
    const valueEl = $('#desktop-appearance-value');
    materialEl.value = info.material || 'none';
    opacityEl.value = String(info.opacity ?? 80);
    const sync = persist => {
      const material = materialEl.value;
      const opacity = Number(opacityEl.value);
      opacityEl.disabled = material === 'none';
      valueEl.textContent = material === 'none' ? '实色' : `${opacity}%`;
      if (persist) window.foxApplyAppearance({ material, opacity });
    };
    materialEl.onchange = () => sync(true);
    opacityEl.oninput = () => sync(true);
    sync(false);
  }
  desktopAppearance();
  // Resolve packaged platform before opening settings, avoiding a late section insertion.
  void desktopRuntime();
  const runtimeSources = new Map();
  const runtimeNames = { 'kiro-cli': 'Kiro CLI', 'sing-box': 'sing-box', codex: 'Codex CLI', claude: 'Claude Code', agy: 'Antigravity CLI' };
  function runtimeRow(r, choices) {
    const managed = r.current;
    const system = Boolean(r.systemInstall) && (r.busy ? r.systemOperation === true
      : (runtimeSources.get(r.name) ?? (managed ? 'managed' : 'system')) === 'system');
    const current = system ? r.systemInstall.version : managed;
    const target = r.latest?.version;
    const order = current && target ? target.localeCompare(current, undefined, { numeric: true }) : null;
    const status = current ? '当前 ' + current : system ? '版本未知' : '未安装';
    const label = system ? (target && (order === null || order > 0) ? '升级 ' + target : order === 0 || order < 0 ? '已是最新' : '更新系统版')
      : target ? (current ? versionAction(current, target) : '安装') + ' ' + target : current ? '拉取最新版' : '安装';
    const download = r.busy && r.phase?.includes('下载') && r.downloaded != null;
    const percent = r.busy ? r.percent ?? (download && r.total > 0 ? Math.min(100, Math.floor(r.downloaded / r.total * 100)) : null) : null;
    const bytes = download && (r.downloaded || r.total) ? ` · ${(r.downloaded / 1048576).toFixed(1)} MB${r.total ? ' / ' + (r.total / 1048576).toFixed(1) + ' MB' : ''}` : '';
    const sameSource = Boolean(r.systemOperation) === system;
    const detail = (sameSource && (r.error || r.cleanupError || r.phase)) || r.latest?.error ||
      (system ? r.systemInstall.path : current ? '' : '首次使用按需下载');
    const progress = percent == null ? '' : ` ${percent}%`;
    const selected = choices[r.name] || current || r.versions[0]?.version;
    return `<div class="runtime-row" data-key="${esc(r.name)}"><div class="runtime-heading"><b>${esc(runtimeNames[r.name] || r.name)}</b>
      ${r.systemInstall ? `<button class="text-button" data-runtime-source="${esc(r.name)}" data-source="${system ? 'system' : 'managed'}" title="切换系统版与托管版" ${r.busy ? 'disabled' : ''}>${system ? '系统版' : '托管版'}</button>` : ''}
      <span>${esc(status + (current && !system ? r.currentValidated ? ' · 已校验' : ' · 非程序校验版' : ''))}</span>
      <button class="secondary-button small" data-install="${esc(r.name)}" data-system="${system}" ${r.busy || (system && order !== null && order <= 0) ? 'disabled' : ''}>${esc(r.busy ? (r.phase || '处理中') + progress : label)}</button>
      ${!system && managed ? `<button class="text-button" data-uninstall="${esc(r.name)}" ${r.busy ? 'disabled' : ''}>卸载</button>` : ''}</div>
      <small class="runtime-detail" title="${esc(detail + bytes)}">${esc(detail + bytes)}</small>
      ${!system && r.versions.length ? `<div class="runtime-versions"><select data-name="${esc(r.name)}" aria-label="${esc(r.name)} 目标版本" ${r.busy ? 'disabled' : ''}>${runtimeOptions(r, selected)}</select><button class="text-button" data-rollback="${esc(r.name)}" ${r.busy ? 'disabled' : ''}>${versionAction(current, selected)}</button></div>` : ''}</div>`;
  }

  let runtimeTimer, lastRuntimes = [];
  function renderRuntimes(runtimes) {
    lastRuntimes = runtimes;
    const list = $('#runtime-list');
    // Preserve a user's version selection while download progress is polled.
    const choices = Object.fromEntries([...list.querySelectorAll('select')].map(s => [s.dataset.name, s.value]));
    reconcileRows(list, runtimes.map(r => runtimeRow(r, choices)).join(''));
    list.querySelectorAll('[data-runtime-source]').forEach(b => b.onclick = () => {
      runtimeSources.set(b.dataset.runtimeSource, b.dataset.source === 'system' ? 'managed' : 'system');
      renderRuntimes(lastRuntimes);
    });
    list.querySelectorAll('[data-install]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try { await api(`/api/runtimes/${b.dataset.install}/install`, 'POST', { system: b.dataset.system === 'true' }); await refreshRuntimes(); }
      catch (e) { settingsNotice(e); b.disabled = false; }
    });
    list.querySelectorAll('[data-uninstall]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try { await api(`/api/runtimes/${b.dataset.uninstall}/uninstall`, 'POST', {}); await refreshRuntimes(); }
      catch (e) { settingsNotice(e); b.disabled = false; }
    });
    list.querySelectorAll('select[data-name]').forEach(select => {
      select.onchange = () => {
        const runtime = runtimes.find(r => r.name === select.dataset.name);
        list.querySelector(`[data-rollback="${select.dataset.name}"]`).textContent = versionAction(runtime.current, select.value);
      };
      select.onchange();
    });
    list.querySelectorAll('[data-rollback]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try { await api(`/api/runtimes/${b.dataset.rollback}/rollback`, 'POST', { version: list.querySelector(`select[data-name="${b.dataset.rollback}"]`).value }); await refreshRuntimes(); }
      catch (e) { settingsNotice(e); b.disabled = false; }
    });
  }
  async function refreshRuntimes() {
    clearTimeout(runtimeTimer);
    if ($('#runtime-modal').classList.contains('hidden')) return;
    const done = loadingRegion($('#runtime-list'), Object.values(runtimeNames).map(name => `<div class="runtime-row loading-placeholder"><b>${name}</b><small>版本 —</small></div>`).join(''));
    try {
      const { runtimes } = await api('/api/runtimes');
      const list = $('#runtime-list');
      // Keep the focused control or open menu intact during status polling.
      if ((list.contains(document.activeElement) && document.activeElement.matches('select, .theme-select')) || list.querySelector('.theme-select[aria-expanded=true]')) {
        if (!$('#runtime-modal').classList.contains('hidden')) runtimeTimer = setTimeout(refreshRuntimes, 1200);
        return;
      }
      renderRuntimes(runtimes);
      $('#runtime-error').classList.add('hidden');
    } catch (e) { $('#runtime-error').textContent = e.message; $('#runtime-error').classList.remove('hidden'); }
    finally { done(); }
    if (!$('#runtime-modal').classList.contains('hidden')) runtimeTimer = setTimeout(refreshRuntimes, 1200);
  }
  $('#runtime-check').onclick = async () => {
    const button = $('#runtime-check'); button.disabled = true; button.textContent = '检查中…';
    try { await api('/api/runtimes/check', 'POST', {}); await refreshRuntimes(); }
    catch (e) { settingsNotice(e); }
    finally { button.disabled = false; button.textContent = '检查更新'; }
  };
  $('#runtime-open').onclick = () => { $('#runtime-modal').classList.remove('hidden'); desktopRuntime(); refreshRuntimes(); void ensureSettingsLoaded(true); };
  function closeRuntimes() { $('#runtime-modal').classList.add('hidden'); clearTimeout(runtimeTimer); }
  $('#runtime-close').onclick = closeRuntimes;
  $('#runtime-modal .modal-backdrop').onclick = closeRuntimes;
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !document.querySelector('.modal:not(.hidden):not(#runtime-modal)')) closeRuntimes(); });

  const settingsNavBtns = [...document.querySelectorAll('#runtime-modal .settings-nav-btn')];
  const settingsPanes = [...document.querySelectorAll('#runtime-modal .settings-pane')];
  function selectSettingsTab(tab) {
    for (const btn of settingsNavBtns) {
      const active = btn.dataset.settingsTab === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const pane of settingsPanes) pane.classList.toggle('hidden', pane.dataset.settingsPane !== tab);
    const panels = $('#runtime-modal .settings-panels');
    if (panels) panels.scrollTop = 0;
  }
  for (const btn of settingsNavBtns) btn.addEventListener('click', () => selectSettingsTab(btn.dataset.settingsTab));

  const videoToolsToggle = $('#video-tools-toggle');
  function applyVideoTools(enabled) {
    const on = Boolean(enabled);
    document.documentElement.dataset.videoTools = on ? 'on' : 'off';
    if (videoToolsToggle) videoToolsToggle.checked = on;
    if (!on) $('#session-tools-modal')?.classList.add('hidden');
    window.dispatchEvent(new CustomEvent('fox:video-tools-changed', { detail: { enabled: on } }));
  }
  applyVideoTools(browserPreference('video-tools', '0') === '1');
  videoToolsToggle?.addEventListener('change', () => {
    const on = Boolean(videoToolsToggle.checked);
    rememberBrowserPreference('video-tools', on ? '1' : '0');
    applyVideoTools(on);
  });

  async function renderTemplates(preloadedSettings) {
    try {
      const settings = preloadedSettings || (await api('/api/settings')).settings;
      const providerList = ['claude', 'codex', 'antigravity', 'kiro', 'ccr', 'deepseek'];
      const catalogs = Object.fromEntries(await Promise.all(providerList.map(async provider => [provider, await templateModels(provider, settings.tools[provider].model)])));
      $('#cli-templates').innerHTML = providerList.map(provider => {
        const value = settings.tools[provider];
        return `<div class="creation-template" data-provider="${provider}"><b class="template-provider"><img class="provider-icon ${provider}-icon" src="${providerFor({provider}).icon}" alt="">${providerFor({provider}).name}</b><label>默认模型<select data-setting="model">${catalogs[provider]}</select></label>${provider === 'ccr' ? '' : `<label>默认思维深度<select data-setting="reasoningEffort">${[['','CLI 默认'],['none','关闭'],['minimal','极低'],['low','低'],['medium','中'],['high','高'],['xhigh','极高'],['max','最高'],['ultra','超高']].map(([key,label]) => `<option value="${key}" ${key === (value.reasoningEffort || '') ? 'selected' : ''}>${label}</option>`).join('')}</select></label>`}<div class="template-options">${settingSwitches(value, {level:'cli', dataSetting:true, threshold:{}})}</div></div>`;
      }).join('');
      $('#cli-templates').querySelectorAll('input, select').forEach(input => input.onchange = async () => {
        const provider = input.closest('[data-provider]').dataset.provider;
        const key = input.dataset.setting, value = key === 'threshold' ? Number(input.value) : ['reasoningEffort', 'model'].includes(key) ? input.value : input.checked;
        input.disabled = true;
        try { await api('/api/settings', 'PATCH', { tools: { [provider]: { [key]: value } } }); settings.tools[provider][key] = value; }
        catch (error) { settingsNotice(error); if (key === 'threshold' || ['reasoningEffort', 'model'].includes(key)) input.value = settings.tools[provider][key]; else input.checked = settings.tools[provider][key]; }
        finally { input.disabled = false; }
      });
    } catch (error) { settingsNotice(error); }
  }
  let retention = { enabled: false, days: 30 };
  let settingsLoadPromise = null;
  const componentSwitches = [...document.querySelectorAll('[data-session-component]')];
  const componentReload = $('#session-components-reload');
  if (componentReload) componentReload.onclick = () => window.location.reload();
  function renderComponentSettings(settings) {
    for (const input of componentSwitches) {
      if (input.dataset.saving) continue;
      input.checked = settings?.[input.dataset.sessionComponent] === true;
      input.disabled = false;
    }
  }
  for (const input of componentSwitches) {
    input.onchange = async () => {
      const checked = input.checked;
      input.disabled = true;
      input.dataset.saving = 'true';
      try {
        await api('/api/settings', 'PATCH', { sessionComponents: { [input.dataset.sessionComponent]: checked } });
        componentReload.classList.remove('hidden');
      } catch (error) {
        input.checked = !checked;
        settingsNotice(error);
      } finally {
        delete input.dataset.saving;
        input.disabled = false;
      }
    };
  }
  function ensureSettingsLoaded(forceRefresh = false) {
    if (settingsLoadPromise && !forceRefresh) return settingsLoadPromise;
    const task = api('/api/settings').then(({ settings }) => {
      renderComponentSettings(settings.sessionComponents);
      retention = { ...retention, ...settings.historyRetention };
      renderRetention();
      for (const item of cleanupItems) {
        if (typeof settings.cleanup?.[item.kind] === 'boolean') item.enabled = settings.cleanup[item.kind];
      }
      $('#attachment-cleanup-hours').value = settings.cleanup?.attachmentHours ?? 72;
      renderCleanup();
      void renderTemplates(settings);
      return settings;
    }).catch(error => {
      if (settingsLoadPromise === task) settingsLoadPromise = null;
      settingsNotice(error, { prefix: '设置读取失败：', suffix: '' });
      throw error;
    });
    settingsLoadPromise = task;
    return task;
  }
  function renderRetention() {
    $('#history-retention-enabled').checked = retention.enabled;
    $('#history-retention-days').value = retention.days;
    $('#history-cleanup-run').disabled = !retention.enabled;
  }
  async function saveRetention() {
    await ensureSettingsLoaded();
    const days = Number($('#history-retention-days').value), enabled = $('#history-retention-enabled').checked;
    if (!Number.isInteger(days) || days < 1 || days > 36500) { settingsNotice('保留天数须为 1–36500 的整数'); renderRetention(); return; }
    const controls = ['#history-retention-enabled', '#history-retention-days'];
    controls.forEach(id => $(id).disabled = true);
    try {
      if (enabled && (!retention.enabled || days < retention.days)) {
        const preview = await api(`/api/history-cleanup?days=${days}`);
        const accepted = await confirmAction({ title: '历史自动清理', danger: true, confirmLabel: '开启清理', body: `<p>历史超过 ${days} 天的会话将被永久删除，无法恢复。</p><p>当前符合条件：${preview.expired} 条。保留项目文件及标记保留的会话。</p>` });
        if (!accepted) return;
      }
      const { settings } = await api('/api/settings', 'PATCH', { historyRetention: { enabled, days } });
      retention = settings.historyRetention;
    } catch (error) { settingsNotice(error); }
    finally { controls.forEach(id => $(id).disabled = false); renderRetention(); }
  }
  $('#history-retention-enabled').onchange = saveRetention;
  $('#history-retention-days').onchange = saveRetention;
  $('#history-cleanup-run').onclick = async () => {
    const feedbackScope = captureNotificationScope();
    const button = $('#history-cleanup-run'); button.disabled = true;
    try {
      const preview = await api('/api/history-cleanup');
      if (!preview.expired) return settingsNotice('没有已过期历史', undefined, feedbackScope);
      if (!await confirmAction({ title: '清理已过期历史', danger: true, confirmLabel: '永久删除', body: `<p>永久删除 ${preview.expired} 条过期历史会话，保留项目文件。</p><p>账号正在登录、导入或删除时跳过；删除时会按需启动 CLI 回收其原生会话资源。</p>` })) return;
      const result = await api('/api/history-cleanup', 'POST', {});
      const nativeFailure = result.nativeErrors?.length ? ` · CLI 资源待回收 ${result.nativeErrors.length}` : '';
      settingsNotice(`已删除 ${result.deleted} · 跳过 ${result.skipped} · 失败 ${result.failed}${nativeFailure}`, undefined, feedbackScope);
    } catch (error) { settingsNotice(error); } finally { renderRetention(); }
  };
  $('#history-clear-all').onclick = async () => {
    const feedbackScope = captureNotificationScope();
    const button = $('#history-clear-all'); button.disabled = true;
    try {
      const preview = await api('/api/history-clear');
      if (!preview.archived) return settingsNotice('没有历史会话', undefined, feedbackScope);
      const scope = `<div class="delete-scope"><p>将永久删除 <b>${preview.archived} 条历史会话</b>，包括标记保留项。</p><div><b>会话记录</b><p>全部删除。附件独立保留，可在附件管理中删除。</p></div><div><b>本项目会话目录</b><p>没有其他会话引用时删除；仍被引用的目录保留。</p></div><div><b>导入及外部目录</b><p>保留，不删除。</p></div></div>`;
      if (!await confirmAction({ title: '清空历史会话', danger: true, confirmLabel: '永久删除', body: scope })) return;
      const result = await api('/api/history-clear', 'POST', {});
      const pending = result.pendingNative ? ` · CLI 资源待回收 ${result.pendingNative}` : '';
      const retained = result.workspaceRetained ? ` · 被引用目录保留 ${result.workspaceRetained}` : '';
      settingsNotice(`已删除 ${result.deleted} · 跳过 ${result.skipped} · 失败 ${result.failed}${retained}${pending}`, undefined, feedbackScope);
    } catch (error) { settingsNotice(error); } finally { button.disabled = false; }
  };

  function renderCleanup() {
    const selected = cleanupItems.filter(item => item.enabled);
    $('#cleanup-summary').textContent = selected.length ? '删除：' + selected.map(item => item.name).join('、') : '请设置清理内容';
    $('#cleanup-run').disabled = !selected.length;
  }
  let cleanupWrites = Promise.resolve();
  $('#attachment-cleanup-hours').onchange = async event => {
    const input = event.target;
    if (!input.reportValidity()) return;
    const hours = Number(input.value);
    try {
      await ensureSettingsLoaded();
      const { settings } = await api('/api/settings', 'PATCH', { cleanup: { attachmentHours: hours } });
      input.value = settings.cleanup.attachmentHours;
    } catch (error) { settingsNotice(error); }
  };
  $('#cleanup-run').disabled = true;
  document.addEventListener('change', event => {
    const input = event.target.closest('[data-cleanup-kind]');
    if (!input) return;
    const item = cleanupItems.find(item => item.kind === input.dataset.cleanupKind);
    if (!item) return;
    item.enabled = input.checked;
    renderCleanup();
    const patch = { cleanup: { [item.kind]: item.enabled } };
    cleanupWrites = cleanupWrites.then(() => api('/api/settings', 'PATCH', patch))
      .catch(error => settingsNotice(error, { prefix: '清理设置保存失败：', suffix: '' }));
  });
  $('#cleanup-settings').onclick = async () => {
    try { await ensureSettingsLoaded(); } catch { return; }
    await confirmAction({
      title: '清理内容', confirmLabel: '完成', cancelLabel: '关闭',
      body: cleanupItems.map(item => `<div><label class="checkbox-label"><input type="checkbox" role="switch" data-cleanup-kind="${item.kind}" ${item.enabled ? 'checked' : ''}>${item.name}</label><p class="settings-note">${item.detail}</p></div>`).join('') + '<p class="settings-note">开关即时保存。保留现有配置、会话及外部目录。</p>',
    });
  };
  $('#cleanup-run').onclick = async () => {
    const feedbackScope = captureNotificationScope();
    const button = $('#cleanup-run');
    const selected = cleanupItems.filter(item => item.enabled);
    button.disabled = true; button.textContent = '清理中…';
    $('#cleanup-settings').disabled = true;
    try {
      const { cleaned, skipped, errors } = await runCleanup(selected.map(item => item.kind));
      settingsNotice(`已清理 ${cleaned} 项${skipped ? `，跳过 ${skipped} 项暂不可清理的残留或使用中的组件` : ''}${errors.length ? '；' + errors.join('；') : ''}`, undefined, feedbackScope);
      await refreshRuntimes();
    } finally {
      button.textContent = '清理'; $('#cleanup-settings').disabled = false; renderCleanup();
    }
  };
}
