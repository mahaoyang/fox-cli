import { $, esc, confirmAction } from './ui.js';
import { api } from './api.js';

export function initAppUpdate() {
  const check = $('#app-update-check'), install = $('#app-update-install'), note = $('#app-update-note');
  const desktop = window.foxDesktop?.update;
  const automatic = $('#app-update-auto'), autoNote = $('#app-update-auto-note');
  let pendingVersion;
  let release, installable = false, installing = false;
  function renderAutomatic(info) {
    $('#app-update-auto-settings').classList.toggle('hidden', !info.installable || !desktop?.setAuto);
    automatic.checked = info.autoUpdate === true;
    pendingVersion = info.pendingVersion;
    if (pendingVersion && !installing) {
      install.textContent = `安装 v${pendingVersion}`;
      install.classList.remove('hidden');
    }
    if (info.installFailure && !installing) note.textContent = info.installFailure;
    const pct = info.downloadProgress?.percent;
    if (installing && typeof pct === 'number') {
      note.textContent = pct >= 100 ? '正在校验安装包…' : `正在下载 ${pct}%`;
    }
    autoNote.textContent = !installing && info.autoUpdate && typeof pct === 'number'
      ? `正在后台下载 ${pct}%`
      : info.autoUpdate && info.pendingVersion && !info.installFailure
        ? `v${info.pendingVersion} 已就绪，下次启动安装`
        : '';
  }
  desktop?.onStatus?.(renderAutomatic);
  automatic.onchange = async () => {
    automatic.disabled = true;
    try { renderAutomatic(await desktop.setAuto(automatic.checked)); }
    catch (error) { automatic.checked = !automatic.checked; autoNote.textContent = error.message; }
    finally { automatic.disabled = false; }
  };
  const info = desktop ? desktop.info() : api('/api/app-update');
  const ready = info.then(value => { $('#app-version').textContent = `v${value.current}`; installable = value.installable === true; renderAutomatic(value); }).catch(error => { note.textContent = error.message; });
  check.onclick = async () => {
    check.disabled = true; install.classList.add('hidden'); note.textContent = '检查中…';
    try {
      await ready;
      release = desktop ? await desktop.check() : await api('/api/app-update/check', 'POST', {});
      const canInstall = release.available && installable && release.installer;
      if (pendingVersion) {
        const status = await desktop.info();
        renderAutomatic(status);
        if (pendingVersion) {
          note.textContent = status.installFailure || `v${pendingVersion} 已下载`;
          return;
        }
      }
      note.textContent = !release.published
        ? '未找到正式版本'
        : canInstall
          ? ''
          : release.available
            ? `发现新版本 v${release.latest}${installable ? '，暂无安装包' : ''}`
            : '已是最新版本';
      if (release.available) {
        install.textContent = canInstall ? `升级至 v${release.latest}` : '前往发布页';
        install.classList.remove('hidden');
      }
    } catch (error) { note.textContent = error.message; }
    finally { check.disabled = false; }
  };
  install.onclick = async () => {
    if (check.disabled || install.disabled || (!pendingVersion && !release)) return;
    if (!pendingVersion && (!installable || !release.installer)) { window.open(release.url, '_blank', 'noopener,noreferrer'); return; }
    const target = pendingVersion || release.latest;
    check.disabled = install.disabled = true;
    try {
      if (!await confirmAction({ title: `升级至 v${target}`, confirmLabel: pendingVersion ? '退出并安装' : '下载并升级', body: `<p>下载校验后将退出并安装 v${esc(target)}，安装约需半分钟，完成后自动重新打开。账号与历史数据保留。</p><p>请先等待当前任务完成。</p>` })) return;
      installing = true;
      note.textContent = '正在准备安装包…';
      await desktop.install();
      note.textContent = '正在启动安装…';
    } catch (error) { note.textContent = error.message; }
    finally { installing = false; check.disabled = install.disabled = false; }
  };
}
