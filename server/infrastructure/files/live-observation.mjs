import fs from 'node:fs';
import { normalizeFlow } from '../../../shared/contracts/flow.js';
import { liveError as fail } from '../../../shared/contracts/live.js';

export const readLiveJson = (file) => {
  if (fs.statSync(file).size > 1024 * 1024) throw fail('协议文件不能超过 1 MiB');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

export function readLiveObservation(watch, previous) {
  try {
    const stat = fs.statSync(watch.source.path);
    const data =
      watch.source.kind === 'json-file'
        ? readLiveJson(watch.source.path)
        : { status: 'available', message: '文件存在（尚未验证）' };
    if (
      watch.source.kind === 'json-file' &&
      !['pending', 'running', 'done', 'error', 'waiting', 'cancelled'].includes(data.status)
    ) {
      throw fail('状态文件缺少有效 status');
    }
    const observation = {
      status: data.status,
      progress: Number.isFinite(data.progress) ? Math.max(0, Math.min(100, data.progress)) : null,
      message: String(data.message || '').slice(0, 2000),
      observedAt: stat.mtime.toISOString(),
      stale: Date.now() - stat.mtimeMs > watch.staleMs
    };
    const artifacts = data.artifacts
      ? normalizeFlow({ nodes: [{ ...previous, artifacts: data.artifacts }], edges: [] }).nodes[0].artifacts
      : previous.artifacts;
    return { observation, artifacts };
  } catch (error) {
    return {
      artifacts: previous.artifacts,
      observation: {
        ...previous.observation,
        status: previous.observation?.status || 'waiting',
        message: error.code === 'ENOENT' ? '等待状态文件' : `无法读取监控：${error.message}`,
        stale: true
      }
    };
  }
}
