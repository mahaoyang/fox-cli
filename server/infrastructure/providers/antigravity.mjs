import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { installedBinary } from '../processes/installed-binary.mjs';

export function antigravityBinary() {
  const binary = installedBinary('agy');
  if (binary) return binary;
  throw new Error('找不到 agy，请安装 Google Antigravity CLI 并将其加入 PATH');
}

export function antigravityEnv(home, env) {
  return { ...env, HOME: home, USERPROFILE: home };
}

const runFile = promisify(execFile);

export async function readAntigravityUsage(binary, { cwd, env }) {
  const { stdout } = await runFile(binary, ['usage', '--json'], { cwd, env, timeout: 20000, windowsHide: true })
    .catch(error => {
      throw new Error(error.killed ? 'Antigravity 额度查询超时' : 'Antigravity 额度查询失败，请检查登录和网络');
    });
  let response;
  try { response = JSON.parse(stdout); }
  catch { throw new Error('Antigravity 返回的额度数据格式无效'); }
  const groups = response?.command?.data?.groups;
  if (response?.status !== 'SUCCESS' || !Array.isArray(groups)) {
    throw new Error('Antigravity 未返回额度，请检查登录和网络');
  }
  return {
    provider: 'antigravity',
    groups: groups.filter(group => typeof group?.name === 'string' && Array.isArray(group.buckets)).map(group => ({
      name: group.name,
      buckets: group.buckets.filter(bucket => typeof bucket?.window === 'string').map(bucket => {
        const reset = Date.parse(bucket.reset_time);
        const fraction = bucket.remaining_fraction;
        return {
          window: bucket.window,
          name: typeof bucket.name === 'string' ? bucket.name : bucket.window,
          remainingFraction: Number.isFinite(fraction) && fraction >= 0 && fraction <= 1 ? fraction : null,
          resetsAt: reset > 0 ? reset : null,
        };
      }),
    })),
  };
}
