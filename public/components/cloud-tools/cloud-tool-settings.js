import { bindCloudTransfer } from './cloud-transfer.js';
import { bindElevenLabsSettings } from './elevenlabs-settings.js';
import { bindFeaturizeSettings } from './featurize-settings.js';
import { api } from '../../core/api.js';
import { insertComponent, loadComponentStyle } from '../../core/component-slots.js';
import { downloadJson } from '../../ui/dom.js';

function bindToolSettings($, transfers, { id, fields, optional = [], required, label, onRender }) {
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

  transfers.set(id, config => {
    revision++;
    render(config);
  });
  const initialRevision = revision;
  void api(endpoint).then(config => {
    if (revision === initialRevision) render(config);
  }).catch(() => {});
}

export function bindCloudToolSettings($, enabled = () => true) {
  const transfers = new Map();
  loadComponentStyle(new URL('./cloud-tool-settings.css', import.meta.url));
  insertComponent('cloud-settings', `<section class="settings-section" id="cloud-providers-section"><h3>第三方服务</h3><div class="settings-action"><button id="cloud-import" class="secondary-button small" type="button">导入配置包</button><button id="cloud-export" class="secondary-button small" type="button">导出配置包</button><input id="cloud-file" type="file" accept=".json" hidden></div><p class="settings-note" role="status" id="cloud-transfer-note"></p><div class="cloud-provider-list"><div class="cloud-provider-item" id="compshare-config-section"><div class="cloud-provider-head"><span>优云智算 <span id="compshare-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="compshare-import-btn" class="secondary-button small" type="button">导入</button><button id="compshare-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="compshare-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="compshare-public-key" autocomplete="off" placeholder="AccessKey ID" /><input id="compshare-private-key" type="password" autocomplete="off" placeholder="AccessKey Secret" /><button id="compshare-save-btn" class="primary-button small" type="button">保存</button></div><input id="compshare-import-file" type="file" accept=".json,.txt,.env" hidden><p id="compshare-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="xiangongyun-config-section"><div class="cloud-provider-head"><span>仙宫云 <span id="xiangongyun-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="xiangongyun-import-btn" class="secondary-button small" type="button">导入</button><button id="xiangongyun-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="xiangongyun-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="xiangongyun-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="xiangongyun-save-btn" class="primary-button small" type="button">保存</button></div><input id="xiangongyun-import-file" type="file" accept=".json,.txt,.env" hidden><p id="xiangongyun-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="fish-audio-config-section"><div class="cloud-provider-head"><span>Fish Audio <span id="fish-audio-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="fish-audio-test-btn" class="secondary-button small" type="button">测试</button><button id="fish-audio-import-btn" class="secondary-button small" type="button">导入</button><button id="fish-audio-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="fish-audio-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="fish-audio-api-key" type="password" autocomplete="off" placeholder="API Key" /><button id="fish-audio-save-btn" class="primary-button small" type="button">保存</button></div><input id="fish-audio-import-file" type="file" accept=".json,.txt,.env" hidden><p id="fish-audio-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="elevenlabs-config-section"><div class="cloud-provider-head"><span>ElevenLabs <span id="elevenlabs-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="elevenlabs-refresh-btn" class="secondary-button small hidden" type="button" title="刷新全部账户额度与到期状态">刷新</button><button id="elevenlabs-import-btn" class="secondary-button small" type="button">导入</button><button id="elevenlabs-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="elevenlabs-clear-btn" class="secondary-button small hidden" type="button">清空</button></div></div><div class="elevenlabs-mode-bar"><div class="elevenlabs-mode-switch" role="radiogroup" aria-label="ElevenLabs 调用方式"><button type="button" role="radio" aria-checked="false" data-el-mode="mcp">MCP</button><button type="button" role="radio" aria-checked="true" class="is-active" data-el-mode="api">API</button></div><div id="elevenlabs-mcp-controls" class="elevenlabs-mcp-controls hidden"><button id="elevenlabs-mcp-create-btn" class="primary-button small" type="button">新建账户</button></div></div><div id="elevenlabs-oauth-box" class="elevenlabs-oauth-box hidden"><div id="elevenlabs-oauth-title" class="elevenlabs-oauth-title">请打开链接完成 ElevenLabs MCP OAuth 授权</div><div class="cloud-provider-bar"><input id="elevenlabs-oauth-url" type="text" readonly aria-label="ElevenLabs OAuth 授权链接" /><a id="elevenlabs-oauth-open" class="primary-button small" href="#" target="_blank" rel="noopener noreferrer">打开授权页</a><button id="elevenlabs-oauth-copy" class="secondary-button small" type="button">复制</button><button id="elevenlabs-oauth-cancel" class="secondary-button small" type="button">取消</button></div></div><div id="elevenlabs-add-bar" class="cloud-provider-bar elevenlabs-add-bar"><input id="elevenlabs-label" autocomplete="off" placeholder="备注名（可选）" /><input id="elevenlabs-api-key" type="password" autocomplete="off" placeholder="API Key (sk_...)" /><input id="elevenlabs-expires-at" type="date" autocomplete="off" aria-label="手动到期日（可选）" title="手动到期日（可选，留空自动读取订阅重置/到期时间）" /><button id="elevenlabs-add-btn" class="primary-button small" type="button">添加</button></div><div id="elevenlabs-api-proxy-bar" class="elevenlabs-api-proxy-bar"></div><div id="elevenlabs-account-list" class="elevenlabs-account-list"></div><input id="elevenlabs-import-file" type="file" accept=".json,.txt,.env" hidden><p id="elevenlabs-note" class="settings-note" role="status"></p></div><div class="cloud-provider-item" id="github-radar-config-section"><div class="cloud-provider-head"><span>趋势雷达 <span id="github-radar-status" class="settings-note">未配置</span></span><div class="settings-action"><button id="github-radar-import-btn" class="secondary-button small" type="button">导入</button><button id="github-radar-export-btn" class="secondary-button small hidden" type="button">导出</button><button id="github-radar-clear-btn" class="secondary-button small hidden" type="button">清除</button></div></div><div class="cloud-provider-bar"><input id="github-radar-base-url" autocomplete="off" placeholder="HTTPS 云端地址（必填）" /><input id="github-radar-server-ip" autocomplete="off" placeholder="服务器 IP（可选）" title="填写 IPv4 后通过 HTTPS 直连，仍校验云端域名证书" /><input id="github-radar-username" autocomplete="off" placeholder="账号" /><input id="github-radar-password" type="password" autocomplete="off" placeholder="密码" /><button id="github-radar-save-btn" class="primary-button small" type="button">保存</button></div><input id="github-radar-import-file" type="file" accept=".json,.txt,.env" hidden><p id="github-radar-note" class="settings-note" role="status"></p></div></div></section>`, 'cloud-tool-settings');
  if (!enabled('compshare')) $('#compshare-config-section')?.remove();
  if (!enabled('xiangongyun')) $('#xiangongyun-config-section')?.remove();
  if (!enabled('fish-audio')) $('#fish-audio-config-section')?.remove();
  if (!enabled('elevenlabs')) $('#elevenlabs-config-section')?.remove();
  if (!enabled('github-radar')) $('#github-radar-config-section')?.remove();
  if (enabled('search-console')) {
    import('./search-console.js').then(module => module.bindSearchConsole($))
      .catch(error => console.error('Search Console 初始化失败', error));
  }
  if (enabled('featurize')) bindFeaturizeSettings($);
  if (!enabled('search-console') && !$('#cloud-providers-section .cloud-provider-item')) $('#cloud-providers-section')?.remove();
  if (enabled('compshare')) bindToolSettings($, transfers, {
    id: 'compshare',
    fields: { publicKey: 'public-key', privateKey: 'private-key' },
    required: '请填写 AccessKey ID 和 AccessKey Secret',
    label: config => config.publicKeyMasked || config.currentProfile || 'default',
  });
  if (enabled('xiangongyun')) bindToolSettings($, transfers, {
    id: 'xiangongyun',
    fields: { apiKey: 'api-key' },
    required: '请填写仙宫云 API Key',
    label: config => config.apiKeyMasked || 'API Key',
  });
  if (enabled('fish-audio')) {
    bindToolSettings($, transfers, {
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
  if (enabled('elevenlabs')) bindElevenLabsSettings($, transfers);
  if (enabled('github-radar')) bindToolSettings($, transfers, {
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
  bindCloudTransfer($, transfers);
  const tab = $('[data-settings-tab="cloud"]');
  if (tab && $('#cloud-providers-section')) {
    if (!$('#cloud-providers-section .cloud-provider-item')) tab.dataset.videoTool = '';
    tab.classList.remove('hidden');
  }
}
