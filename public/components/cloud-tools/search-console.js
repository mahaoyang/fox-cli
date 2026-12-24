import { api } from '../../core/api.js';

export function bindSearchConsole($) {
  const provider = document.createElement('div');
  provider.className = 'cloud-provider-item gsc-provider';
  provider.innerHTML = `
    <div class="cloud-provider-head">
      <span class="gsc-title"><span class="gsc-name">Google Search Console</span><span id="gsc-status" class="gsc-badge" role="status"></span></span>
      <div class="settings-action">
        <button id="gsc-youtube" class="secondary-button small hidden" type="button" title="使用已导入的 YouTube 桌面客户端授权">用 YouTube 客户端</button>
        <button id="gsc-import" class="secondary-button small" type="button" title="导入 Google 桌面客户端 JSON 并授权">导入 JSON</button>
        <input id="gsc-file" type="file" accept=".json" hidden>
        <button id="gsc-clear" class="secondary-button small gsc-danger hidden" type="button" title="清除本地授权">清除</button>
      </div>
    </div>
    <div id="gsc-pending" class="gsc-panel hidden">
      <span id="gsc-pending-text" class="gsc-panel-text"></span>
      <div class="gsc-panel-actions">
        <button id="gsc-cancel" class="secondary-button small" type="button">取消</button>
        <a id="gsc-open" target="_blank" rel="noopener noreferrer" class="primary-button small">打开授权页</a>
      </div>
    </div>
    <div id="gsc-site-row" class="gsc-panel hidden">
      <span class="gsc-panel-label">站点</span>
      <select id="gsc-site" aria-label="Search Console 站点（所有会话共用）"></select>
    </div>
    <p id="gsc-error" class="gsc-error" role="alert"></p>
    <p class="settings-note gsc-hint">只读访问，所有会话共用所选站点。需先<a href="https://console.cloud.google.com/apis/library/searchconsole.googleapis.com" target="_blank" rel="noopener noreferrer">启用 Search Console API</a>。</p>`;
  $('#cloud-providers-section .cloud-provider-list').append(provider);
  const status = $('#gsc-status'), file = $('#gsc-file'), select = $('#gsc-site'), error = $('#gsc-error');
  const open = $('#gsc-open');
  let timer, revision = 0, savedSite = '';
  async function update(payload) {
    clearTimeout(timer);
    const request = ++revision;
    select.disabled = true;
    try {
      const data = await api('/api/search-console', payload ? 'POST' : 'GET', payload);
      if (request !== revision) return;
      const { pending, site, sites, authUrl, hasYoutubeClient } = data;
      savedSite = site;
      error.textContent = data.error || (data.invalid ? '本地授权文件无法读取，请重新授权或清除。' : '');
      status.textContent = data.invalid && !pending ? '授权无效' : pending ? (authUrl ? '等待授权' : '验证中') : site ? '已授权' : sites.length ? '请选择站点' : '未授权';
      status.dataset.state = pending ? 'pending' : data.invalid ? 'danger' : site ? 'ok' : sites.length ? 'pending' : 'idle';
      $('#gsc-pending').classList.toggle('hidden', !pending);
      $('#gsc-pending-text').textContent = authUrl ? '在浏览器中登录 Google 并同意只读授权' : '正在验证授权并读取站点…';
      $('#gsc-youtube').classList.toggle('hidden', pending || !hasYoutubeClient);
      $('#gsc-import').classList.toggle('hidden', pending);
      $('#gsc-clear').classList.toggle('hidden', pending || (!data.invalid && !sites.length));
      open.classList.toggle('hidden', !authUrl);
      if (authUrl) open.href = authUrl;
      else open.removeAttribute('href');
      $('#gsc-site-row').classList.toggle('hidden', pending || !sites.length);
      select.replaceChildren(...sites.map(value => new Option(value, value)));
      if (!site) {
        const placeholder = new Option('选择已授权站点', '');
        placeholder.disabled = true;
        select.prepend(placeholder);
      }
      select.value = site;
      if (pending) timer = setTimeout(() => update(), 1500);
    } catch (e) {
      if (request !== revision) return;
      select.value = savedSite;
      error.textContent = e.message;
      if (!payload && !$('#gsc-pending').classList.contains('hidden')) timer = setTimeout(() => update(), 3000);
    } finally {
      if (request === revision) select.disabled = false;
    }
  }
  $('#gsc-youtube').onclick = () => update({ action: 'authorize', youtube: true });
  $('#gsc-import').onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    try {
      const client = JSON.parse(await selected.text());
      await update({ action: 'authorize', client });
    } catch { error.textContent = '无法读取客户端 JSON'; }
  };
  $('#gsc-cancel').onclick = () => update({ action: 'cancel' });
  $('#gsc-clear').onclick = () => {
    if (confirm('清除所有 Fox 会话使用的本地 Search Console 授权？Google 端授权将保留。')) update({ action: 'clear' });
  };
  select.onchange = () => update({ action: 'select', site: select.value });
  update();
}
