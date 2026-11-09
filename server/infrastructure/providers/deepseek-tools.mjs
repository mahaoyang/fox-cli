import { trackCommand } from '../processes/command-scope.mjs';
export { releaseDeepseekCommands } from '../processes/command-scope.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const definitions = [
  ['read_file', 'Read a UTF-8 file relative to the working directory.', { path: { type: 'string' } }, ['path']],
  ['write_file', 'Write a UTF-8 file relative to the working directory.', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']],
  ['run_command', 'Run a shell command in the working directory. Use for listing, searching, builds and tests. Commands run until they exit or the user stops the turn; long-running commands have no fixed time limit.', { command: { type: 'string' } }, ['command']],
];
export const deepseekTools = definitions.map(([name, description, properties, required]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } }));

export async function executeDeepseekTool(name, args, cwd, signal, processSignal = signal) {
  signal.throwIfAborted();
  if (name === 'run_command') {
    if (typeof args.command !== 'string' || !args.command.trim()) throw new Error('命令不能为空');
    return await new Promise((resolve, reject) => {
      const marker = randomUUID();
      const child = spawn(args.command, { cwd, shell: true, signal, env: { ...process.env, FOX_DEEPSEEK_COMMAND_SCOPE: marker }, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      const append = chunk => { output = (output + chunk).slice(-64000); };
      trackCommand(processSignal, child, marker);
      child.stdout.on('data', append); child.stderr.on('data', append);
      child.once('error', reject);
      child.once('close', code => resolve(`Exit ${code}\n${output}`));
    });
  }
  if (!['read_file', 'write_file'].includes(name)) throw new Error('未知工具');
  if (typeof args.path !== 'string' || !args.path) throw new Error('文件路径不能为空');
  const file = path.resolve(cwd, args.path);
  if (name === 'read_file') {
    const handle = await fs.open(file, 'r');
    try { const buffer = Buffer.alloc(64000); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0); return buffer.subarray(0, bytesRead).toString('utf8'); }
    finally { await handle.close(); }
  }
  if (typeof args.content !== 'string') throw new Error('文件内容无效');
  await fs.writeFile(file, args.content); return 'Written';
}
