import { $, esc, confirmAction } from './ui.js';
import { api } from './api.js';

export function initAppUpdate() {
  const check = $('#app-update-check'), install = $('#app-update-install'), note = $('#app-update-note');
  const desktop = window.foxDesktop?.update;
  const automatic = $('#app-update-auto'), autoNote = $('#app-update-auto-note');
  let release, installable = false;
  function renderAutomatic(info) {
    $('#app-update-auto-settings').classList.toggle('hidden', !info.installable || !desktop?.setAuto);
    automatic.checked = info.autoUpdate === true;
    autoNote.textContent = info.autoUpdate && info.pendingVersion
      ? `v${info.pendingVersion} 已就绪，下次启动时安装。`
      : '后台下载，下次启动时安装。';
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
    check.disabled = true; install.classList.add('hidden'); note.textContent = '正在检查 GitHub Release…';
    try {
      await ready;
      release = desktop ? await desktop.check() : await api('/api/app-update/check', 'POST', {});
      note.textContent = !release.published ? '未找到可访问的正式 Release，请确认仓库已公开并发布正式版本。' : release.available ? `发现新版本 v${release.latest}` : `当前 v${release.current} 已是最新正式版本。`;
      if (release.available) {
        install.textContent = installable && release.installer ? `升级至 v${release.latest}` : '前往发布页';
        install.classList.remove('hidden');
        if (installable && !release.installer) note.textContent += '，暂未提供可校验的安装包。';
      }
    } catch (error) { note.textContent = error.message; }
    finally { check.disabled = false; }
  };
  install.onclick = async () => {
    if (!release) return;
    if (!installable || !release.installer) { window.open(release.url, '_blank', 'noopener,noreferrer'); return; }
    if (!await confirmAction({ title: `升级至 v${release.latest}`, confirmLabel: '下载并升级', body: `<p>下载并校验安装包后，将退出 Fox CLI 并启动安装。请先等待当前任务完成。</p><p>当前版本 v${esc(release.current)}，账号配置和历史数据保留。</p>` })) return;
    check.disabled = install.disabled = true;
    note.textContent = '正在下载并校验安装包，请稍候…';
    try { await desktop.install(); note.textContent = '安装程序已启动，正在退出…'; }
    catch (error) { note.textContent = error.message; }
    finally { check.disabled = install.disabled = false; }
  };
}
