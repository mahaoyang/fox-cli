import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { realUserHome } from '../processes/agent-env.mjs';

const execute = promisify(execFile);
const id = 'builtin:featurize';
const text = value => typeof value === 'string' ? value : '';
const number = value => Number.isFinite(value) ? value : null;

function rows(value, project) {
  return Array.isArray(value) ? value.filter(row => row && typeof row === 'object').map(project) : [];
}

export function createFeaturizeComponent({ ROOT, home = realUserHome(), run = execute }) {
  const cli = path.join(home, '.agents', 'skills', 'featurize', 'scripts', 'fz.py');
  const directory = path.join(ROOT, 'vendor', 'featurize');
  const contractPath = path.join(directory, 'CONTRACT.md');
  let pending;

  async function read() {
    if (!existsSync(cli)) return { status: 'uninstalled' };
    const { stdout } = await run('python3', [cli, 'context', '--json'], {
      env: { ...process.env, HOME: home },
      timeout: 25000,
      maxBuffer: 1024 * 1024,
    }).catch(() => { throw new Error('无法读取 Featurize 状态，请检查 WSL 中的 Python、网络与官方登录状态。'); });
    let data;
    try { data = JSON.parse(stdout); } catch {}
    if (!data?.user || !Array.isArray(data.instances) || !Array.isArray(data.queues) || !Array.isArray(data.catalog)) {
      throw new Error('Featurize 返回的状态格式无效。');
    }
    return {
      status: 'connected',
      name: text(data.user.name),
      balance: number(data.user.balance),
      instances: rows(data.instances, item => ({
        id: text(item.short_id) || text(item.id), name: text(item.name), status: text(item.status),
        gpu: text(item.gpu_type), units: number(item.gpu_count), price: number(item.price_per_hour),
        dueAt: text(item.dued_at),
      })),
      queueCount: data.queues.length,
      catalog: rows(data.catalog, item => ({
        type: text(item.type), available: number(item.available_units), price: number(item.price_per_hour),
      })),
    };
  }

  return {
    id,
    describe() {
      const contract = statSync(contractPath, { throwIfNoEntry: false });
      return {
        id, name: 'featurize', displayName: 'Featurize', path: directory, contractPath,
        contractRevision: contract ? `${contract.mtimeMs}:${contract.size}` : '',
        description: '查询余额、GPU 库存和实例，按需查看 SSH、租用及退还流程',
        exists: Boolean(contract) && existsSync(cli), builtin: true,
      };
    },
    settings: {
      key: 'featurize-status',
      read() {
        pending ??= read().finally(() => { pending = undefined; });
        return pending;
      },
    },
  };
}
