import { noteWriter } from '../../ui/settings.js';
import { downloadJson } from '../../ui/dom.js';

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
  const say = noteWriter($('#cloud-transfer-note'));
  if (!save || !transfers.size) {
    save?.parentElement.remove();
    return;
  }
  async function run(operation) {
    if (save.disabled) return;
    save.disabled = load.disabled = true;
    say('处理中…');
    try {
      await operation();
    } catch (error) {
      say(error.message, true);
    } finally {
      save.disabled = load.disabled = false;
    }
  }
  save.addEventListener('click', () => run(async () => {
    const ids = [];
    for (const [id, provider] of transfers) {
      if (await provider.configured()) ids.push(id);
    }
    if (!ids.length) return say('没有可导出的第三方服务配置');
    if (!window.confirm(`导出 ${ids.join('、')}？文件含明文密钥、密码、令牌和代理配置，仅限可信设备使用，导入后请删除。`)) return say('已取消');
    const providers = {};
    for (const id of ids) providers[id] = await transfers.get(id).exportConfig();
    downloadJson('fox-cloud.json', { format: 'fox-cloud-v1', providers });
    say('在另一台电脑的「第三方服务 → 导入配置包」选择 fox-cloud.json');
  }));
  load.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected) return;
    void run(async () => {
      const providers = readCloudBundle(await selected.text());
      const ids = Object.keys(providers).filter(id => transfers.has(id));
      if (!ids.length) return say('请先启用配置包对应的组件', true);
      const notices = ids.map(id => transfers.get(id).importNotice || `${id} 的现有配置将被覆盖`);
      if (!window.confirm(`导入 ${ids.join('、')}？${notices.join('，')}。仅导入可信来源的文件。`)) return say('已取消');
      const results = [];
      let failed = false;
      for (const [id, payload] of Object.entries(providers)) {
        if (!transfers.has(id)) {
          results.push(`${id} 未启用，已跳过`);
          continue;
        }
        try {
          await transfers.get(id).importConfig(payload);
          results.push(`${id} 已导入`);
        } catch (error) {
          failed = true;
          results.push(`${id} 导入失败：${error.message}`);
        }
      }
      say(results.join(' · '), failed);
    });
  });
}
