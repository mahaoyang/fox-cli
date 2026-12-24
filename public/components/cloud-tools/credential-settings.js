import { api } from '../../core/api.js';
import { bindProviderConfig, configHeader } from './provider-config.js';

// All markup and field names here are repository-owned. Values from the server
// are assigned only through textContent or input.value.
export function mount({ $, section, id }) {
  const { title, fields, optional = [], required, label, test } = providers[id];
  section.innerHTML = `
    ${configHeader(id, title, test ? `<button id="${id}-test-btn" class="secondary-button small" type="button">测试</button>` : '')}
    <div class="settings-form-row">
      ${Object.values(fields).map(field => `<input id="${id}-${field.name}" autocomplete="off" type="${field.secret ? 'password' : 'text'}" aria-label="${field.placeholder}" placeholder="${field.placeholder}" ${field.hint ? `title="${field.hint}"` : ''}>`).join('')}
      <button id="${id}-save-btn" class="primary-button small" type="button">保存</button>
    </div>
    <p id="${id}-note" class="settings-note" role="status"></p>`;
  const status = $(`#${id}-status`);
  const save = $(`#${id}-save-btn`);
  const clear = $(`#${id}-clear-btn`);
  const exportButton = $(`#${id}-export-btn`);
  const testButton = $(`#${id}-test-btn`);
  const inputs = Object.entries(fields).map(([key, field]) => [key, $(`#${id}-${field.name}`)]);
  const endpoint = `/api/tools/${id}-config`;
  const { run, say, transfer } = bindProviderConfig({
    id, $, render,
    setBusy(value) {
      save.disabled = value;
      if (testButton) testButton.disabled = value;
    },
  });

  function render(config, submitted) {
    status.textContent = config.configured ? `已配置 · ${label(config)}` : '未配置';
    exportButton.classList.toggle('hidden', !config.configured);
    clear.classList.toggle('hidden', !config.configured || config.source !== 'file');
    for (const [key, input] of inputs) {
      // Never overwrite edits made while a read or save was in flight.
      if (fields[key].prefill) {
        const previous = submitted?.[key] ?? input.defaultValue;
        if (input.value.trim() === previous) input.value = config[key] || '';
        input.defaultValue = config[key] || '';
      } else if (submitted && input.value.trim() === submitted[key]) {
        input.value = '';
      }
    }
  }

  save.addEventListener('click', () => {
    const values = Object.fromEntries(inputs.map(([key, input]) => [key, input.value.trim()]));
    if (Object.entries(values).some(([key, value]) => !optional.includes(key) && !value)) {
      say(required, true);
      return;
    }
    void run(async () => {
      const config = await api(endpoint, 'PUT', values);
      render(config, values);
      say(`已写入 ${config.configPath}`);
    }, '保存失败');
  });

  clear.addEventListener('click', () => {
    void run(async () => {
      render(await api(endpoint, 'DELETE'));
      say('已清除配置');
    }, '清除失败');
  });

  if (testButton) {
    testButton.onclick = () => run(async () => {
      say('正在测试连接…');
      await api(test, 'POST', {}, { timeout: 20000, retry: false });
      say('连接正常，API Key 有效');
    }, '连接测试失败');
  }
  return transfer;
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
      baseUrl: { name: 'base-url', prefill: true, placeholder: '云端地址（https://）' },
      serverIp: { name: 'server-ip', prefill: true, placeholder: '服务器 IP（可选）', hint: '填写 IPv4 后通过 HTTPS 直连，仍校验云端域名证书' },
      username: { name: 'username', placeholder: '账号' },
      password: { name: 'password', placeholder: '密码', secret: true },
    },
    optional: ['serverIp'],
    required: '请填写趋势雷达云端地址、账号与密码',
    label: config => [config.username || '云端', config.serverIp && '直连'].filter(Boolean).join(' · '),
  },
};
