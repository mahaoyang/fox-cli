import { $, api, esc, toast } from './ui.js';

export function initSettings() {
  async function desktopRuntime() {
    if (!window.foxDesktop?.runtime) return;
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
      $('#desktop-runtime-note').textContent = info.notice || `当前：${info.mode === 'wsl' ? 'WSL · ' + info.distro : 'Windows 原生'}。两种环境的数据分别保存，切换不会迁移。`;
      $('#desktop-runtime-save').onclick = async () => { try { await window.foxDesktop.setRuntime({ mode: $('#desktop-mode').value, distro: $('#desktop-distro').value }); } catch(e) { toast(e.message); } };
    } catch(e) { toast(e.message); }
  }
  let runtimeTimer;
  async function refreshRuntimes() {
    clearTimeout(runtimeTimer);
    if ($('#runtime-modal').classList.contains('hidden')) return;
    try {
      const { runtimes } = await api('/api/runtimes');
      const list = $('#runtime-list');
      // Keep the focused control or open menu intact during status polling.
      if ((list.contains(document.activeElement) && document.activeElement.matches('select, .theme-select')) || list.querySelector('.theme-select[aria-expanded=true]')) {
        if (!$('#runtime-modal').classList.contains('hidden')) runtimeTimer = setTimeout(refreshRuntimes, 1200);
        return;
      }
      // Preserve a user's version selection while download progress is polled.
      const choices = Object.fromEntries([...list.querySelectorAll('select')].map(s => [s.dataset.name, s.value]));
      list.innerHTML = runtimes.map(r => `<div class="runtime-row"><div class="runtime-heading"><b>${r.name === 'kiro-cli' ? 'Kiro CLI' : r.name === 'sing-box' ? 'sing-box' : r.name === 'codex' ? 'Codex CLI' : esc(r.name)}</b><span>${r.current ? '当前 ' + esc(r.current) : '未安装'}</span><button class="secondary-button small" data-install="${r.name}" ${r.busy ? 'disabled' : ''}>${r.busy ? '处理中…' : r.current ? '升级' : '安装'}</button></div><small>${esc(r.error || r.phase || '首次使用自动安装')}${r.busy && r.downloaded ? ` · ${(r.downloaded / 1048576).toFixed(1)} MB${r.total ? ' / ' + (r.total / 1048576).toFixed(1) + ' MB' : ''}` : ''}</small>${r.versions.length ? `<div class="runtime-versions"><select data-name="${r.name}" aria-label="${r.name} 回退版本" ${r.busy ? 'disabled' : ''}>${r.versions.map(v => `<option value="${esc(v.version)}" ${(choices[r.name] || r.current) === v.version ? 'selected' : ''}>${esc(v.version)}${v.version === r.current ? ' · 当前' : ' · 已校验'}</option>`).join('')}</select><button class="text-button" data-rollback="${r.name}" ${r.busy || r.versions.length < 2 ? 'disabled' : ''}>回退 / 切换</button></div>` : ''}</div>`).join('');
      list.querySelectorAll('[data-install]').forEach(b => b.onclick = async () => { b.disabled = true; try { await api(`/api/runtimes/${b.dataset.install}/install`, 'POST', {}); await refreshRuntimes(); } catch (e) { toast(e.message); b.disabled = false; } });
      list.querySelectorAll('[data-rollback]').forEach(b => b.onclick = async () => {
        b.disabled = true;
        try { await api(`/api/runtimes/${b.dataset.rollback}/rollback`, 'POST', { version: list.querySelector(`select[data-name="${b.dataset.rollback}"]`).value }); await refreshRuntimes(); toast('已切换，下次启动生效'); }
        catch (e) { toast(e.message); b.disabled = false; }
      });
      $('#runtime-error').classList.add('hidden');
    } catch (e) { $('#runtime-error').textContent = e.message; $('#runtime-error').classList.remove('hidden'); }
    if (!$('#runtime-modal').classList.contains('hidden')) runtimeTimer = setTimeout(refreshRuntimes, 1200);
  }
  $('#runtime-open').onclick = () => { $('#runtime-modal').classList.remove('hidden'); desktopRuntime(); refreshRuntimes(); };
  function closeRuntimes() { $('#runtime-modal').classList.add('hidden'); clearTimeout(runtimeTimer); }
  $('#runtime-close').onclick = closeRuntimes;
  $('#runtime-modal .modal-backdrop').onclick = closeRuntimes;
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeRuntimes(); });

  $('#cleanup-orphans').onclick = async () => {
    const button = $('#cleanup-orphans'); button.disabled = true; button.textContent = '清理中…';
    try {
      const result = await api('/api/cleanup', 'POST', {});
      toast(result.errors.length ? `已清理 ${result.cleaned} 项；${result.errors.join('；')}` : result.cleaned ? `已清理 ${result.cleaned} 个残留目录` : '没有残留文件');
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; button.textContent = '清理残留'; }
  };


}
