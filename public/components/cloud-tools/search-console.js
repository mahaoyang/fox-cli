import { api } from '../../core/api.js';

export function bindSearchConsole($) {
  const provider = document.createElement('div');
  provider.className = 'cloud-provider-item gsc-provider';
  provider.dataset.videoTool = '';
  provider.innerHTML = `
    <div class="cloud-provider-head">
      <span>Google Search Console <span id="gsc-status" class="settings-note" role="status"></span></span>
      <div class="settings-action">
        <button id="gsc-youtube" class="secondary-button small hidden" type="button" title="使用已导入的 YouTube 桌面客户端授权">用 YouTube 客户端</button>
        <button id="gsc-import" class="secondary-button small" type="button" title="导入 Google 桌面客户端 JSON 并授权">导入 JSON</button>
        <input id="gsc-file" type="file" accept=".json" hidden>
        <button id="gsc-clear" class="secondary-button small hidden" type="button" title="清除本地授权">清除</button>
      </div>
    </div>
    <div id="gsc-pending" class="gsc-panel hidden">
      <span id="gsc-pending-text" class="gsc-panel-text"></span>
      <div class="gsc-panel-actions">
        <button id="gsc-cancel" class="secondary-button small" type="button">取消</button>
        <a id="gsc-open" target="_blank" rel="noopener noreferrer" class="primary-button small">打开授权页</a>
      </div>
    </div>
    <details id="gsc-sites" class="settings-note hidden">
      <summary>
        <svg class="lucide" aria-hidden="true"><use href="/icons.svg#chevron-right"></use></svg>
        <span></span>
      </summary>
      <ul></ul>
    </details>
    <p id="gsc-error" class="gsc-error" role="alert"></p>
    <p class="settings-note gsc-hint hidden">只读访问。授权前请先<a href="https://console.cloud.google.com/apis/library/searchconsole.googleapis.com" target="_blank" rel="noopener noreferrer">启用 Search Console API</a>。</p>`;
  $('#cloud-providers-section .cloud-provider-list').append(provider);
  const status = $('#gsc-status'), file = $('#gsc-file'), error = $('#gsc-error');
  const open = $('#gsc-open'), details = $('#gsc-sites');
  let timer, revision = 0;
  async function update(payload) {
    if (document.documentElement.dataset.videoTools !== 'on') return;
    clearTimeout(timer);
    const request = ++revision;
    try {
      const data = await api('/api/search-console', payload ? 'POST' : 'GET', payload);
      if (request !== revision) return;
      const { pending, sites, authUrl, hasYoutubeClient } = data;
      const authorized = sites.length > 0;
      details.classList.toggle('hidden', pending || !authorized);
      if (pending || !authorized) details.open = false;
      $('#gsc-sites summary span').textContent = `可用站点（${sites.length}）`;
      $('#gsc-sites ul').replaceChildren(...sites.map(site => {
        const item = document.createElement('li');
        item.textContent = site;
        return item;
      }));
      $('.gsc-hint').classList.toggle('hidden', pending || authorized);
      error.textContent = data.error || (data.invalid ? '本地授权文件无法读取，请重新授权或清除。' : '');
      status.textContent = data.invalid && !pending ? '授权无效' : pending ? (authUrl ? '等待授权' : '验证中') : authorized ? '已授权' : '未授权';
      $('#gsc-pending').classList.toggle('hidden', !pending);
      $('#gsc-pending-text').textContent = authUrl ? '在浏览器中登录 Google 并同意只读授权' : '正在验证授权并读取站点…';
      $('#gsc-youtube').classList.toggle('hidden', pending || !hasYoutubeClient);
      $('#gsc-import').classList.toggle('hidden', pending);
      $('#gsc-clear').classList.toggle('hidden', pending || (!data.invalid && !authorized));
      open.classList.toggle('hidden', !authUrl);
      if (authUrl) open.href = authUrl;
      else open.removeAttribute('href');
      if (pending) timer = setTimeout(() => update(), 1500);
    } catch (e) {
      if (request !== revision) return;
      error.textContent = e.message;
      if (!payload && !$('#gsc-pending').classList.contains('hidden')) timer = setTimeout(() => update(), 3000);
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
  window.addEventListener('fox:video-tools-changed', ({ detail }) => {
    if (detail.enabled) return update();
    clearTimeout(timer);
    revision++;
  });
  update();
}
