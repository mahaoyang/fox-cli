import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
let source = await fs.readFile(new URL('../server/infrastructure/providers/runtimes.mjs', import.meta.url), 'utf8');
source = source.replace(/from '(\.\.?\/[^']+)'/g, (_, relative) => `from '${new URL(relative, new URL('../server/infrastructure/providers/runtimes.mjs', import.meta.url)).href}'`);
source = source.replace('const execute = promisify(execFile);', 'const execute = (...args) => globalThis.__runtimeLayoutExecute(...args);');
const {RuntimeManager} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-layout-'));
try {
 for (const legacy of [false, true]) {
  const directory = path.join(root, legacy ? 'legacy' : 'single'); await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, 'kiro-cli'), 'fixture');
  if (legacy) for (const name of ['kiro-cli-chat','kiro-cli-term']) await fs.writeFile(path.join(directory, name), 'legacy companion');
  const commands = [], probes = [];
  globalThis.__runtimeLayoutExecute = async (binary, args) => {
   assert.equal(binary, path.join(directory, 'kiro-cli'));
   commands.push(args);
   return {stdout: args[0] === '--version' ? 'kiro-cli 3.0.0' : 'ACP --agent-engine'};
  };
  const manager = new RuntimeManager(path.join(root, 'data'), {platform: 'linux', runtimeProbe: async (...args) => probes.push(args)});
  await manager.verify('kiro-cli', directory, '3.0.0');
  assert.deepEqual(commands, [['--version']]);
  assert.deepEqual(probes, [['kiro-cli',path.join(directory,'kiro-cli')]]);
 }
 console.log('PASS: single/legacy layouts verify through main binary; compatibility is checked by runtime probe');
} finally {delete globalThis.__runtimeLayoutExecute; await fs.rm(root,{recursive:true,force:true});}
