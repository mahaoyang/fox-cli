import { api } from '../../modules/api.js';
import { insertComponent, loadComponentStyle } from '../../core/component-slots.js';

function downloadJson(filename, data) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bindToolSettings($, { id, fields, required, label }) {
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
    if (Object.values(values).some(value => !value)) {
      if (note) note.textContent = required;
      return;
    }
    void change(async () => {
      const config = await api(endpoint, 'PUT', values);
      render(config);
      for (const [key, input] of inputs) if (input?.value.trim() === values[key]) input.value = '';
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

export function bindCloudToolSettings($, enabled = () => true) {
  loadComponentStyle(new URL('./cloud-tool-settings.css', import.meta.url));
  insertComponent('general-settings', `<section class="settings-section" id="cloud-providers-section"><h3>云厂商</h3><div class="cloud-provider-list"><div class="cloud-provider-item" id="compshare-config-section"><div class="cloud-provider-head"><span>优云智算 <span id="compshare-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="compshare-import-btn" class="secondary-button small" type="button">导入</button><button id="compshare-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="compshare-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="compshare-public-key" autocomplete="off" placeholder="AccessKey ID" /><input id="compshare-private-key" type="password" autocomplete="off" placeholder="AccessKey Secret" /><button id="compshare-save-btn" class="primary-button small" type="button">保存</button></div><input id="compshare-import-file" type="file" accept=".json,.txt,.env" hidden><p id="compshare-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="xiangongyun-config-section"><div class="cloud-provider-head"><span>仙宫云 <span id="xiangongyun-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="xiangongyun-import-btn" class="secondary-button small" type="button">导入</button><button id="xiangongyun-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="xiangongyun-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="xiangongyun-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="xiangongyun-save-btn" class="primary-button small" type="button">保存</button></div><input id="xiangongyun-import-file" type="file" accept=".json,.txt,.env" hidden><p id="xiangongyun-note" class="settings-note" role="status"></p></div></div></section>`, 'cloud-tool-settings');
  if (!enabled('compshare')) $('#compshare-config-section')?.remove();
  if (!enabled('xiangongyun')) $('#xiangongyun-config-section')?.remove();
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
}
