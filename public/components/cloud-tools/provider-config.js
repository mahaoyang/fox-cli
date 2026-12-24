import { api } from '../../core/api.js';
import { downloadJson } from '../../ui/dom.js';
import { noteWriter } from '../../ui/settings.js';

// Static view declarations only. Credential values never enter the template.
export function configHeader(id, title, extraAction = '') {
  return `
    <div class="cloud-provider-head">
      <span>${title} <span id="${id}-status" class="settings-note" role="status">未配置</span></span>
      <div class="ui-cluster">
        ${extraAction}
        <button id="${id}-import-btn" class="secondary-button small" type="button">导入</button>
        <button id="${id}-export-btn" class="secondary-button small hidden" type="button">导出</button>
        <button id="${id}-clear-btn" class="secondary-button small hidden" type="button">清除</button>
        <input id="${id}-import-file" type="file" accept=".json,.txt,.env" hidden>
      </div>
    </div>`;
}

// Each mounted service owns its initial read and its single-item and bundle writes.
export function bindProviderConfig({ id, $, render, setBusy, status, importNotice, afterImport }) {
  const endpoint = `/api/tools/${id}-config`;
  const statusUrl = status || endpoint;
  const say = noteWriter($(`#${id}-note`));
  const file = $(`#${id}-import-file`);
  const buttons = ['import', 'export', 'clear'].map(action => $(`#${id}-${action}-btn`));
  const [load, save] = buttons;
  let busy = false;
  let initialPending = true;

  async function exclusive(operation) {
    if (busy) throw new Error('该服务正在处理其他操作，请稍后重试');
    busy = true;
    initialPending = false;
    try {
      for (const button of buttons) button.disabled = true;
      setBusy(true);
      await operation();
    } finally {
      busy = false;
      for (const button of buttons) button.disabled = false;
      setBusy(false);
    }
  }

  // Individual operations report locally. Bundle imports report per-service results together.
  async function run(operation, failure) {
    if (busy) return;
    try { await exclusive(operation); }
    catch (error) { say(error.message || failure, true); }
  }

  const exportConfig = () => api(`${endpoint}/export`);
  async function importConfig(text) {
    const config = await api(`${endpoint}/import`, 'POST', { text });
    render(config);
    return config;
  }
  load.onclick = () => file.click();
  save.onclick = () => run(async () => {
    downloadJson(`${id}-config.json`, await exportConfig());
    say(`已导出 ${id}-config.json`);
  }, '导出失败');
  file.onchange = () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected) return;
    void run(async () => {
      const config = await importConfig(await selected.text());
      if (afterImport) await afterImport(config, say);
      else say(`已导入并写入 ${config.configPath}`);
    }, '导入失败');
  };

  void api(statusUrl).then(config => {
    if (initialPending) render(config);
  }).catch(error => {
    if (initialPending) say(error.message || '读取配置失败', true);
  });

  return {
    run, say,
    transfer: {
      importNotice, exportConfig,
      async configured() {
        const config = await api(statusUrl);
        return Boolean(config.configured || config.totalCount);
      },
      importConfig: payload => exclusive(() => importConfig(JSON.stringify(payload))),
    },
  };
}
