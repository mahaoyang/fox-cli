import { api } from '../../core/api.js';

// Read-only account status; Featurize itself is installed and signed in from WSL.
export function bindFeaturizeSettings($) {
  const provider = document.createElement('div');
  provider.className = 'cloud-provider-item';
  provider.innerHTML = `
    <div class="cloud-provider-head">
      <span>Featurize <span id="featurize-status" class="settings-note" role="status">待查询</span></span>
      <button id="featurize-refresh" class="secondary-button small" type="button">查询状态</button>
    </div>
    <a id="featurize-install" class="settings-note hidden" href="https://docs.featurize.cn/docs/manual/ai-assistant" target="_blank" rel="noopener noreferrer">在 WSL 安装并连接 Featurize</a>
    <div id="featurize-details" class="settings-note"></div>`;
  $('#cloud-providers-section .cloud-provider-list').append(provider);
  const status = $('#featurize-status');
  const button = $('#featurize-refresh');
  const install = $('#featurize-install');
  const details = $('#featurize-details');
  const price = value => value === null ? '—' : `¥${value}/小时`;
  const list = labels => {
    const element = document.createElement('ul');
    for (const label of labels) {
      const row = document.createElement('li');
      row.textContent = label;
      element.append(row);
    }
    return element;
  };

  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '查询中…';
    install.classList.add('hidden');
    details.replaceChildren();
    try {
      const data = await api('/api/tools/featurize-status', 'GET', undefined, { timeout: 30000, retry: false });
      if (data.status === 'uninstalled') {
        status.textContent = '未安装';
        install.classList.remove('hidden');
        return;
      }
      status.textContent = data.name ? `已连接 · ${data.name}` : '已连接';
      const overview = document.createElement('div');
      const balance = data.balance === null ? '—' : `¥${data.balance.toFixed(2)}`;
      overview.textContent = `余额 ${balance} · ${data.instances.length} 台实例 · ${data.queueCount} 个排队`;
      details.append(overview);
      if (data.instances.length) details.append(list(data.instances.map(item => [
        item.name || item.id, item.status, item.gpu && `${item.gpu}${item.units ? ` × ${item.units}` : ''}`,
        price(item.price), item.dueAt && `到期 ${item.dueAt}`,
      ].filter(Boolean).join(' · '))));
      const catalog = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '机型与参考价格';
      catalog.append(summary);
      catalog.append(data.catalog.length ? list(data.catalog.map(item =>
        `${item.type} · 可用 ${item.available ?? '—'} · ${price(item.price)}`)) : '暂无机型');
      details.append(catalog);
    } catch (error) {
      status.textContent = '查询失败';
      details.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
