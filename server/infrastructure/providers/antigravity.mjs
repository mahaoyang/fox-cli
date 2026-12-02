import { installedBinary } from '../processes/installed-binary.mjs';

export function antigravityBinary() {
  const binary = installedBinary('agy');
  if (binary) return binary;
  throw new Error('找不到 agy，请安装 Google Antigravity CLI 并将其加入 PATH');
}

export function antigravityEnv(home, env) {
  return { ...env, HOME: home, USERPROFILE: home };
}
