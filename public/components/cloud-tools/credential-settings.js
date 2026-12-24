import { api } from '../../core/api.js';
import { downloadJson } from '../../ui/dom.js';

// All markup and field names here are repository-owned. Values from the server
// are assigned only through textContent or input.value.
export function mount({ $, section, transfers, id }) {
  const { title, fields, optional = [], required, label, onRender, test } = providers[id];
  section.innerHTML = `
    <div class="cloud-provider-head">
      <span>${title} <span id="${id}-status" class="settings-note">未配置</span></span>
      <div class="settings-action">
        ${test ? `<button id="${id}-test-btn" class="secondary-button small" type="button">测试</button>` : ''}
        <button id="${id}-import-btn" class="secondary-button small" type="button">导入</button>
        <button id="${id}-export-btn" class="secondary-button small hidden" type="button">导出</button>
        <button id="${id}-clear-btn" class="secondary-button small hidden" type="button">清除</button>
      </div>
    </div>
    <div class="cloud-provider-bar">
      ${Object.values(fields).map(field => `<input id="${id}-${field.name}" autocomplete="off" type="${field.secret ? 'password' : 'text'}" placeholder="${field.placeholder}" ${field.hint ? `title="${field.hint}"` : ''}>`).join('')}
      <button id="${id}-save-btn" class="primary-button small" type="button">保存</button>
    </div>
    <input id="${id}-import-file" type="file" accept=".json,.txt,.env" hidden>
    <p id="${id}-note" class="settings-note" role="status"></p>`;
  const status = $(`#${id}-status`);
  if (!status) return;
  const note = $(`#${id}-note`);
  const save = $(`#${id}-save-btn`);
  const clear = $(`#${id}-clear-btn`);
  const importButton = $(`#${id}-import-btn`);
  const exportButton = $(`#${id}-export-btn`);
  const importFile = $(`#${id}-import-file`);
  const inputs = Object.entries(fields).map(([key, field]) => [key, $(`#${id}-${field.name}`)]);
  const endpoint = `/api/tools/${id}-config`;
  let revision = 0;
  let writing = false;

  function render(config) {
    status.textContent = config.configured ? `已配置 · ${label(config)}` : '未配置';
    exportButton?.classList.toggle('hidden', !config.configured);
    clear?.classList.toggle('hidden', !config.configured || config.source !== 'file');
    onRender?.($, config);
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

  if (test) {
    const button = $(`#${id}-test-btn`);
    button.onclick = async () => {
      button.disabled = true;
      note.textContent = '正在测试连接…';
      try { await api(test, 'POST', {}, { timeout: 20000, retry: false }); note.textContent = '连接正常，API Key 有效'; }
      catch (error) { note.textContent = error.message || '连接测试失败'; }
      finally { button.disabled = false; }
    };
  }
  transfers.set(id, {
    status: endpoint,
    accept(config) { revision++; render(config); },
  });
  const initialRevision = revision;
  void api(endpoint).then(config => {
    if (revision === initialRevision) render(config);
  }).catch(() => {});
}

const providers = {
  compshare: {
    title: '优云智算',
    fields: {
      publicKey: { name: 'public-key', placeholder: 'AccessKey ID' },
      privateKey: { name: 'private-key', placeholder: 'AccessKey Secret', secret: true },
    },
    required: '请填写 AccessKey ID 和 AccessKey Secret',
    label: config => config.publicKeyMasked || config.currentProfile || 'default',
  },
  xiangongyun: {
    title: '仙宫云',
    fields: { apiKey: { name: 'api-key', placeholder: 'API Key', secret: true } },
    required: '请填写仙宫云 API Key',
    label: config => config.apiKeyMasked || 'API Key',
  },
  'fish-audio': {
    title: 'Fish Audio',
    fields: { apiKey: { name: 'api-key', placeholder: 'API Key', secret: true } },
    required: '请填写 Fish Audio API Key',
    label: config => config.apiKeyMasked || 'API Key',
    test: '/api/fish-audio/test',
  },
  'github-radar': {
    title: '趋势雷达',
    fields: {
      baseUrl: { name: 'base-url', placeholder: 'HTTPS 云端地址（必填）' },
      serverIp: { name: 'server-ip', placeholder: '服务器 IP（可选）', hint: '填写 IPv4 后通过 HTTPS 直连，仍校验云端域名证书' },
      username: { name: 'username', placeholder: '账号' },
      password: { name: 'password', placeholder: '密码', secret: true },
    },
    optional: ['serverIp'],
    required: '请填写趋势雷达云端地址、账号与密码',
    label: config => [config.username || '云端', config.serverIp && '直连'].filter(Boolean).join(' · '),
    onRender($, config) {
      const baseInput = $('#github-radar-base-url');
      if (baseInput) baseInput.value = config.baseUrl || '';
      $('#github-radar-server-ip').value = config.serverIp || '';
    },
  },
};
