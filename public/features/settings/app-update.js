import { $, confirmAction, toast } from '../../ui/dom.js';
import { api } from '../../core/api.js';

export function initAppUpdate() {
  const check = $('#app-update-check'), install = $('#app-update-install'), note = $('#app-update-note');
  const desktop = window.foxDesktop?.update;
  const automatic = $('#app-update-auto'), autoNote = $('#app-update-auto-note');
  if (window.foxDesktop?.platform === 'win32' && desktop?.syncTime) {
    const clock = $('#app-sync-time');
    clock.classList.remove('hidden');
    clock.onclick = async () => {
      clock.disabled = true;
      clock.setAttribute('aria-busy', 'true');
      try { toast(await desktop.syncTime()); }
      catch { toast('无法启动 Windows 校时'); }
      finally {
        clock.disabled = false;
        clock.removeAttribute('aria-busy');
      }
    };
  }
  let status = {};
  let release;
  let checking = false;
  let confirming = false;
  let installing = false;

  function render() {
    const canInstall = status.installable && (status.pendingVersion || (release?.available && release.installer));
    const showRelease = release?.available && !canInstall;
    check.classList.toggle('hidden', Boolean(canInstall));
    install.classList.toggle('hidden', !canInstall && !showRelease);
    install.textContent = canInstall ? '升级' : '前往发布页';
    check.disabled = install.disabled = checking || confirming || installing;
    $('#app-update-auto-settings').classList.toggle('hidden', !status.installable || !desktop?.setAuto);
    automatic.checked = status.autoUpdate === true;
    const pct = status.downloadProgress?.percent;
    if (installing && typeof pct === 'number') {
      note.textContent = pct >= 100 ? '正在校验安装包…' : `正在下载 ${pct}%`;
    }
    autoNote.textContent = installing ? ''
      : status.autoUpdate && typeof pct === 'number' ? `正在后台下载 ${pct}%`
      : status.installFailure || (status.pendingVersion
        ? status.autoUpdate ? '新版本已就绪，下次启动安装' : '新版本已下载'
        : '');
  }

  function updateStatus(value) {
    status = value;
    $('#app-version').textContent = `v${value.current}`;
    render();
  }

  let receivedStatus = false;
  desktop?.onStatus?.(value => {
    receivedStatus = true;
    updateStatus(value);
  });
  const info = desktop ? desktop.info() : api('/api/app-update');
  const ready = info.then(value => {
    if (!receivedStatus) updateStatus(value);
  }).catch(error => { if (!receivedStatus) note.textContent = error.message; });

  automatic.onchange = async () => {
    automatic.disabled = true;
    try { updateStatus(await desktop.setAuto(automatic.checked)); }
    catch (error) {
      render();
      autoNote.textContent = error.message;
    } finally { automatic.disabled = false; }
  };

  check.onclick = async () => {
    checking = true;
    release = undefined;
    note.textContent = '检查中…';
    render();
    try {
      await ready;
      release = desktop ? await desktop.check() : await api('/api/app-update/check', 'POST', {});
      note.textContent = !release.published ? '未找到正式版本'
        : !release.available ? '已是最新版本'
        : status.installable && release.installer ? ''
        : `发现新版本 v${release.latest}${status.installable ? '，暂无安装包' : ''}`;
    } catch (error) { note.textContent = error.message; }
    finally { checking = false; render(); }
  };

  install.onclick = async () => {
    if (checking || confirming || installing) return;
    if (!status.pendingVersion && (!status.installable || !release?.installer)) {
      if (release?.available) window.open(release.url, '_blank', 'noopener,noreferrer');
      return;
    }
    confirming = true;
    render();
    try {
      if (!await confirmAction({ title: '升级到最新版本', confirmLabel: '升级', body: '<p>下载校验后将退出并安装，完成后自动重新打开。账号与历史数据保留。</p><p>请先等待当前任务完成。</p>' })) return;
      confirming = false;
      installing = true;
      note.textContent = '正在准备安装包…';
      render();
      await desktop.install();
      note.textContent = '正在启动安装…';
    } catch (error) { release = undefined; note.textContent = error.message; }
    finally { confirming = installing = false; render(); }
  };
}
