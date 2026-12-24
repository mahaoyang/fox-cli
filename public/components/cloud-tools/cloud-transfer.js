import { api } from '../../core/api.js';
import { downloadJson } from '../../ui/dom.js';

export function mcpAccountConfig(config, id) {
  const account = config.accounts.find(item => item.id === id);
  if (!account?.oauth?.refresh_token && !account?.oauth?.access_token) {
    throw new Error('账户授权已变更，请重新授权后导出');
  }
  const { label, oauth, proxy, enabled, expires_at } = account;
  return {
    mode: 'mcp',
    mcp_url: config.mcp_url,
    mcp_client_id: config.mcp_client_id || '',
    accounts: [{ id, label, oauth, proxy, enabled, expires_at }],
  };
}

export function readCloudBundle(text) {
  const data = JSON.parse(text);
  if (data?.format !== 'fox-cloud-v1' || !data.providers || Array.isArray(data.providers)
      || typeof data.providers !== 'object' || !Object.keys(data.providers).length
      || Object.values(data.providers).some(value => !value || typeof value !== 'object' || Array.isArray(value))) {
    throw new Error('请选择 Fox CLI 第三方服务配置包，单项文件请在对应服务下导入');
  }
  return data.providers;
}

export function bindCloudTransfer($, transfers) {
  const save = $('#cloud-export');
  const load = $('#cloud-import');
  const file = $('#cloud-file');
  const note = $('#cloud-transfer-note');
  if (!save || !transfers.size) {
    save?.parentElement.remove();
    return;
  }
  async function run(operation) {
    save.disabled = load.disabled = true;
    note.textContent = '处理中…';
    try {
      note.textContent = await operation();
    } catch (error) {
      note.textContent = error.message;
    } finally {
      save.disabled = load.disabled = false;
    }
  }
  save.addEventListener('click', () => run(async () => {
    const ids = [];
    for (const id of transfers.keys()) {
      const config = await api(id === 'elevenlabs' ? '/api/elevenlabs/accounts' : `/api/tools/${id}-config`);
      if (config.configured || config.totalCount) ids.push(id);
    }
    if (!ids.length) return '没有可导出的第三方服务配置';
    if (!window.confirm(`导出 ${ids.join('、')}？文件含明文密钥、密码、令牌和代理配置，仅限可信设备使用，导入后请删除。`)) return '已取消';
    const providers = {};
    for (const id of ids) providers[id] = await api(`/api/tools/${id}-config/export`);
    downloadJson('fox-cloud.json', { format: 'fox-cloud-v1', providers });
    return '在另一台电脑的「第三方服务 → 导入配置包」选择 fox-cloud.json';
  }));
  load.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected) return;
    void run(async () => {
      const providers = readCloudBundle(await selected.text());
      const ids = Object.keys(providers).filter(id => transfers.has(id));
      if (!ids.length) return '请先启用配置包对应的组件';
      if (!window.confirm(`导入 ${ids.join('、')}？ElevenLabs 合并账户并更新模式，其他服务的现有配置将被覆盖。仅导入可信来源的文件。`)) return '已取消';
      const results = [];
      for (const [id, payload] of Object.entries(providers)) {
        if (!transfers.has(id)) {
          results.push(`${id} 未启用，已跳过`);
          continue;
        }
        try {
          const config = await api(`/api/tools/${id}-config/import`, 'POST', { text: JSON.stringify(payload) });
          transfers.get(id)(config);
          results.push(`${id} 已导入`);
        } catch (error) {
          results.push(`${id} 导入失败：${error.message}`);
        }
      }
      return results.join(' · ');
    });
  });
}
