import { backgroundTaskName, backgroundTaskDescription, backgroundTaskSchema } from '../../../shared/contracts/background-task.js';
import { trackCommand } from '../processes/command-scope.mjs';
export { releaseDeepseekCommands } from '../processes/command-scope.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

const definitions = [
  ['read_file', 'Read a UTF-8 file. For history pages use limit 4000 and continue from the reported byte offset.', { path: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 4, maximum: 64000 } }, ['path']],
  ['search_history', 'Find archived DeepSeek tool output or older dialogue in this conversation by keywords, filename, or task name. Returns original page paths and short excerpts.', { query: { type: 'string' } }, ['query']],
  ['write_file', 'Write a UTF-8 file relative to the working directory.', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']],
  ['run_command', 'Run a shell command in the working directory. Use for listing, searching, builds and tests. Commands run until they exit or the user stops the turn; long-running commands have no fixed time limit.', { command: { type: 'string' } }, ['command']],
];
export const deepseekTools = definitions.map(([name, description, properties, required]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } }));

export const backgroundTaskTool = { type: 'function', function: {
  name: backgroundTaskName, description: backgroundTaskDescription, parameters: backgroundTaskSchema,
} };

export async function executeDeepseekTool(name, args, cwd, signal, processSignal = signal, pageStore) {
  signal.throwIfAborted();
  if (name === 'search_history') {
    if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 200) throw new Error('历史搜索需要 1 到 200 个字符');
    const matches = await pageStore.search(args.query, signal);
    return matches.length ? JSON.stringify(matches) : '未找到匹配的历史页';
  }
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
    try {
      const offset = args.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('文件偏移无效');
      const limit = args.limit ?? 64000;
      if (!Number.isSafeInteger(limit) || limit < 4 || limit > 64000) throw new Error('文件读取长度无效');
      const buffer = Buffer.alloc(limit + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead < buffer.length) return buffer.subarray(0, bytesRead).toString('utf8');
      let end = limit;
      // The extra byte tells us whether the next offset lands inside a UTF-8 character.
      while (end > limit - 3 && (buffer[end] & 0xc0) === 0x80) end--;
      return `${buffer.subarray(0, end).toString('utf8')}\n[文件未读完，下一次 read_file 的 offset：${offset + end}]`;
    }
    finally { await handle.close(); }
  }
  if (typeof args.content !== 'string') throw new Error('文件内容无效');
  await fs.writeFile(file, args.content); return 'Written';
}
