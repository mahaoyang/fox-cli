import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lockStore } from '../server/infrastructure/persistence/lock.mjs';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-lock-'));
const children = [];
const source = `
  import { lockStore } from ${JSON.stringify(new URL('../server/infrastructure/persistence/lock.mjs', import.meta.url).href)};
  process.on('message', () => {
    try { lockStore(process.argv[1]); process.send('acquired'); }
    catch (error) { process.send(error.message, () => process.exit(1)); }
  });
  process.send('ready');
`;
async function compete() {
  const group = Array.from({ length: 6 }, () => spawn(process.execPath,
    ['--input-type=module', '-e', source, directory], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  children.push(...group);
  await Promise.all(group.map(child => once(child, 'message')));
  const outcomes = group.map(child => once(child, 'message').then(([message]) => message));
  for (const child of group) child.send('start');
  const results = await Promise.all(outcomes);
  assert.equal(results.filter(value => value === 'acquired').length, 1, results.join('\n'));
  assert.ok(results.every(value => value === 'acquired' || value.includes('另一后端')));
  return group[results.indexOf('acquired')];
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}
try {
  const first = await compete();
  await stop(first);
  assert.equal(JSON.parse(await fs.readFile(path.join(directory, 'backend.lock'), 'utf8')).pid, first.pid);
  await stop(await compete());
  await fs.writeFile(path.join(directory, 'backend.lock'), JSON.stringify({
    pid: 2147483647, platform: process.platform === 'win32' ? 'linux' : 'win32',
  }));
  assert.throws(() => lockStore(directory), /另一系统环境/);
  console.log('PASS: one store owner during parallel startup and stale lock recovery after process death');
} finally {
  await Promise.all(children.map(stop));
  await fs.rm(directory, { recursive: true, force: true });
}
