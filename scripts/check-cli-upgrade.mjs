import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RuntimeManager } from '../server/infrastructure/providers/runtimes.mjs';
import { probeRuntime } from '../server/infrastructure/providers/runtime-probe.mjs';

const data = process.env.FOX_DATA_DIR || path.join(os.homedir(), '.fox-cli-manager');
const manager = new RuntimeManager(data);
const args = process.argv.slice(2);
if (args.some(arg => arg !== '--latest' && !arg.startsWith('--profile='))) throw new Error('Usage: npm run test:cli -- [--latest] [--profile=<配置 ID>]');
const selected = args.filter(arg => arg.startsWith('--profile='));
if (selected.length > 1 || selected[0] === '--profile=') throw new Error('请指定一个配置 ID');
let profile;
if (selected.length) {
  const id = selected[0].slice('--profile='.length);
  const records = JSON.parse(await fs.readFile(path.join(data, 'instances.json'), 'utf8'));
  profile = records.find(item => item.id === id && !item.archived && !item.simulation);
  if (!profile || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('找不到可用的真实账号配置');
}
for (const name of profile ? [profile.provider === 'codex' ? 'codex' : 'kiro-cli'] : ['kiro-cli', 'codex']) {
  if (process.argv.includes('--latest')) await manager.start(name);
  const binary = await manager.resolve(name);
  const report = await probeRuntime(name, binary, profile ? { profileHome: path.join(data, 'profiles', profile.id) } : {});
  console.log(JSON.stringify({ ...report, version: manager.records[name].current }));
}
