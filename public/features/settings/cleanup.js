import { api } from '../../core/api.js';

// Single cleanup logic shared by the history-bar button and Settings → 缓存清理.
export const cleanupItems = [
  { kind: 'attachments', name: '无引用附件', detail: '按附件管理中设置的时间删除无引用附件（默认 72 小时）', enabled: true },
  { kind: 'packages', name: '安装包缓存', detail: '删除下载、解压残留', enabled: true },
  { kind: 'orphans', name: '配置与会话残留', detail: '删除已移除配置、已永久删除会话及无主会话目录；保留历史、共享及外部目录', enabled: true },
  { kind: 'versions', name: '非当前版本', detail: '删除历史及已校验版本，仅保留当前版本；运行中的组件跳过', enabled: false },
];
const routes = {
  attachments: [['/api/attachments/cleanup']],
  orphans: [['/api/cleanup'], ['/api/projects/cleanup']],
  packages: [['/api/runtimes/cleanup', { kind: 'packages' }]],
  versions: [['/api/runtimes/cleanup', { kind: 'versions' }]],
};

export async function enabledCleanupKinds() {
  const { settings } = await api('/api/settings');
  return cleanupItems.filter(item => typeof settings.cleanup?.[item.kind] === 'boolean' ? settings.cleanup[item.kind] : item.enabled).map(item => item.kind);
}

export async function runCleanup(kinds) {
  const total = { cleaned: 0, skipped: 0, bytes: 0, errors: [] };
  for (const kind of kinds) for (const [url, payload] of routes[kind] || []) {
    try {
      const r = await api(url, 'POST', payload || {});
      total.cleaned += r.cleaned || 0; total.skipped += r.skipped || 0; total.bytes += r.bytes || 0; total.errors.push(...(r.errors || []));
    } catch (error) { total.errors.push(`${cleanupItems.find(i => i.kind === kind).name}：${error.message}`); }
  }
  return total;
}
