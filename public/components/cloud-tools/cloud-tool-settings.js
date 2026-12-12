import { api } from '../../modules/api.js';
import { insertComponent, loadComponentStyle } from '../../core/component-slots.js';

function downloadJson(filename, data) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindToolSettings($, { id, fields, optional = [], required, label, onRender }) {
  const status = $(`#${id}-status`);
  if (!status) return;
  const note = $(`#${id}-note`);
  const save = $(`#${id}-save-btn`);
  const clear = $(`#${id}-clear-btn`);
  const importButton = $(`#${id}-import-btn`);
  const exportButton = $(`#${id}-export-btn`);
  const importFile = $(`#${id}-import-file`);
  const inputs = Object.entries(fields).map(([key, field]) => [key, $(`#${id}-${field}`)]);
  const endpoint = `/api/tools/${id}-config`;
  let revision = 0;
  let writing = false;

  function render(config) {
    status.textContent = config.configured ? `已配置 · ${label(config)}` : '未配置';
    exportButton?.classList.toggle('hidden', !config.configured);
    clear?.classList.toggle('hidden', !config.configured || config.source !== 'file');
    onRender?.(config);
  }

  async function change(operation, failure) {
    if (writing) return;
    writing = true;
    revision++;
    for (const button of [save, clear, importButton, exportButton]) if (button) button.disabled = true;
    try { await operation(); }
    catch (error) { if (note) note.textContent = error.message || failure; }
    finally {
      writing = false;
      for (const button of [save, clear, importButton, exportButton]) if (button) button.disabled = false;
    }
  }

  save?.addEventListener('click', () => {
    const values = Object.fromEntries(inputs.map(([key, input]) => [key, input?.value.trim() || '']));
    if (Object.entries(values).some(([key, value]) => !optional.includes(key) && !value)) {
      if (note) note.textContent = required;
      return;
    }
    void change(async () => {
      const config = await api(endpoint, 'PUT', values);
      render(config);
      for (const [key, input] of inputs) if (input?.value.trim() === values[key] && !optional.includes(key)) input.value = '';
      if (note) note.textContent = `已写入 ${config.configPath}`;
    }, '保存失败');
  });

  importButton?.addEventListener('click', () => importFile?.click());
  exportButton?.addEventListener('click', () => {
    void change(async () => {
      const payload = await api(`${endpoint}/export`);
      downloadJson(`${id}-config.json`, payload);
      if (note) note.textContent = `已导出 ${id}-config.json`;
    }, '导出失败');
  });
  importFile?.addEventListener('change', () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    void change(async () => {
      const config = await api(`${endpoint}/import`, 'POST', { text: await file.text() });
      render(config);
      if (note) note.textContent = `已导入并写入 ${config.configPath}`;
    }, '导入失败');
  });
  clear?.addEventListener('click', () => {
    void change(async () => {
      render(await api(endpoint, 'DELETE'));
      if (note) note.textContent = '已清除配置';
    }, '清除失败');
  });

  const initialRevision = revision;
  void api(endpoint).then(config => {
    if (revision === initialRevision) render(config);
  }).catch(() => {});
}

function bindFeaturizeSettings($) {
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

export function bindCloudToolSettings($, enabled = () => true) {
  loadComponentStyle(new URL('./cloud-tool-settings.css', import.meta.url));
  insertComponent('general-settings', `<section class="settings-section" id="cloud-providers-section"><h3>云厂商</h3><div class="cloud-provider-list"><div class="cloud-provider-item" id="compshare-config-section"><div class="cloud-provider-head"><span>优云智算 <span id="compshare-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="compshare-import-btn" class="secondary-button small" type="button">导入</button><button id="compshare-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="compshare-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="compshare-public-key" autocomplete="off" placeholder="AccessKey ID" /><input id="compshare-private-key" type="password" autocomplete="off" placeholder="AccessKey Secret" /><button id="compshare-save-btn" class="primary-button small" type="button">保存</button></div><input id="compshare-import-file" type="file" accept=".json,.txt,.env" hidden><p id="compshare-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="xiangongyun-config-section"><div class="cloud-provider-head"><span>仙宫云 <span id="xiangongyun-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="xiangongyun-import-btn" class="secondary-button small" type="button">导入</button><button id="xiangongyun-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="xiangongyun-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="xiangongyun-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="xiangongyun-save-btn" class="primary-button small" type="button">保存</button></div><input id="xiangongyun-import-file" type="file" accept=".json,.txt,.env" hidden><p id="xiangongyun-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="fish-audio-config-section"><div class="cloud-provider-head"><span>Fish Audio <span id="fish-audio-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="fish-audio-test-btn" class="secondary-button small" type="button">测试</button><button id="fish-audio-import-btn" class="secondary-button small" type="button">导入</button><button id="fish-audio-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="fish-audio-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="fish-audio-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="fish-audio-save-btn" class="primary-button small" type="button">保存</button></div><input id="fish-audio-import-file" type="file" accept=".json,.txt,.env" hidden><p id="fish-audio-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="github-radar-config-section"><div class="cloud-provider-head"><span>趋势雷达 <span id="github-radar-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="github-radar-import-btn" class="secondary-button small" type="button">导入</button><button id="github-radar-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="github-radar-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="github-radar-base-url" autocomplete="off" placeholder="HTTPS 云端地址（必填）" /><input id="github-radar-server-ip" autocomplete="off" placeholder="服务器 IP（可选）" title="填写 IPv4 后通过 HTTPS 直连，仍校验云端域名证书" /><input id="github-radar-username" autocomplete="off" placeholder="账号" /><input id="github-radar-password" type="password" autocomplete="off" placeholder="密码" /><button id="github-radar-save-btn" class="primary-button small" type="button">保存</button></div><input id="github-radar-import-file" type="file" accept=".json,.txt,.env" hidden><p id="github-radar-note" class="settings-note" role="status"></p></div></div></section>`, 'cloud-tool-settings');
  if (!enabled('compshare')) $('#compshare-config-section')?.remove();
  if (!enabled('xiangongyun')) $('#xiangongyun-config-section')?.remove();
  if (!enabled('fish-audio')) $('#fish-audio-config-section')?.remove();
  if (!enabled('github-radar')) $('#github-radar-config-section')?.remove();
  if (enabled('featurize')) bindFeaturizeSettings($);
  if (!$('#cloud-providers-section .cloud-provider-item')) $('#cloud-providers-section')?.remove();
  if (enabled('compshare')) bindToolSettings($, {
    id: 'compshare',
    fields: { publicKey: 'public-key', privateKey: 'private-key' },
    required: '请填写 AccessKey ID 和 AccessKey Secret',
    label: config => config.publicKeyMasked || config.currentProfile || 'default',
  });
  if (enabled('xiangongyun')) bindToolSettings($, {
    id: 'xiangongyun',
    fields: { apiKey: 'api-key' },
    required: '请填写仙宫云 API Key',
    label: config => config.apiKeyMasked || 'API Key',
  });
  if (enabled('fish-audio')) {
    bindToolSettings($, {
      id: 'fish-audio',
      fields: { apiKey: 'api-key' },
      required: '请填写 Fish Audio API Key',
      label: config => config.apiKeyMasked || 'API Key',
    });
    const testBtn = $('#fish-audio-test-btn');
    const noteEl = $('#fish-audio-note');
    testBtn?.addEventListener('click', async () => {
      testBtn.disabled = true;
      if (noteEl) noteEl.textContent = '正在测试连接…';
      try {
        await api('/api/fish-audio/test', 'POST', {}, { timeout: 20000, retry: false });
        if (noteEl) noteEl.textContent = '连接正常，API Key 有效';
      } catch (error) {
        if (noteEl) noteEl.textContent = error.message || '连接测试失败';
      } finally {
        testBtn.disabled = false;
      }
    });
  }
  if (enabled('github-radar')) bindToolSettings($, {
    id: 'github-radar',
    fields: { baseUrl: 'base-url', serverIp: 'server-ip', username: 'username', password: 'password' },
    optional: ['serverIp'],
    required: '请填写趋势雷达云端地址、账号与密码',
    label: config => [config.username || '云端', config.serverIp && '直连'].filter(Boolean).join(' · '),
    onRender: config => {
      const baseInput = $('#github-radar-base-url');
      if (baseInput) baseInput.value = config.baseUrl || '';
      $('#github-radar-server-ip').value = config.serverIp || '';
    },
  });
}
