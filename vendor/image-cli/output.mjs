import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32 } from 'node:zlib';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');

function fileStamp(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0 ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : null;
}

// An incomplete copy may already have its final length. Verify chunks through IEND.
function readPng(file) {
  if (!fileStamp(file)) return;
  const data = readFileSync(file);
  if (!data.subarray(0, 8).equals(signature)) return;
  let pixels = false;
  for (let i = 8; i + 12 <= data.length;) {
    const length = data.readUInt32BE(i);
    const type = data.toString('latin1', i + 4, i + 8);
    const end = i + 8 + length;
    if (end + 4 > data.length || crc32(data.subarray(i + 4, end)) !== data.readUInt32BE(end)) return;
    if (i === 8 && (type !== 'IHDR' || length !== 13 || !data.readUInt32BE(16) || !data.readUInt32BE(20))) return;
    if (type === 'IDAT' && length) pixels = true;
    if (type === 'IEND') return pixels && !length && end + 4 === data.length ? data : undefined;
    i = end + 4;
  }
}

// Only this invocation owns the generator and its process group. A successful
// probe captures the validated bytes before the CLI can alter them on shutdown.
async function runGenerator({ cli, args, env, cwd, file, timeout }) {
  const grouped = process.platform !== 'win32';
  const owner = process.ppid;
  const child = spawn(cli, args, { cwd, env, detached: grouped, stdio: ['ignore', 'inherit', 'inherit'] });
  let poll, deadline, force, previous, image, failure;
  function signal(name) {
    if (!child.pid) return;
    try {
      if (grouped) process.kill(-child.pid, name);
      else if (child.exitCode === null && !child.signalCode) child.kill(name);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  function stop(error) {
    failure ??= error;
    if (force) return;
    clearInterval(poll);
    clearTimeout(deadline);
    signal('SIGTERM');
    force = setTimeout(() => signal('SIGKILL'), 1000);
  }
  const cancel = () => stop(new Error('已取消生图'));
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  try {
    for (const name of signals) process.on(name, cancel);
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
      if (file) deadline = setTimeout(() => stop(new Error(`${cli} 等待 ${timeout} 秒超时`)), timeout * 1000);
      poll = setInterval(() => {
        if (process.ppid !== owner) return cancel();
        if (!file) return;
        try {
          const stamp = fileStamp(file);
          if (stamp && stamp === previous) {
            image = readPng(file);
            if (image) stop();
          }
          previous = stamp;
        } catch (error) {
          if (error.code !== 'ENOENT') stop(error);
        }
      }, 500);
    });
    if (failure) throw failure;
    return { code: code ?? child.signalCode, image };
  } finally {
    clearInterval(poll);
    clearTimeout(deadline);
    clearTimeout(force);
    for (const name of signals) process.off(name, cancel);
    // Helpers can retain output pipes after their group leader exits.
    if (grouped) signal('SIGKILL');
  }
}

export async function runImageCli({ cli, env, directory, target, makeArgs, timeout }) {
  mkdirSync(directory, { recursive: true });
  // Legacy calls may produce several arbitrarily named files. Respect their exit status.
  const cwd = target ? mkdtempSync(path.join(directory, '.fox-image-')) : directory;
  try {
    const file = target && path.join(cwd, 'output.png');
    const args = makeArgs(cwd, file);
    const { code, image } = await runGenerator({ cli, args, env, cwd, file, timeout });
    if (!target) return typeof code === 'number' ? code : 1;
    const result = image ?? readPng(file);
    if (!result) throw new Error(`${cli} 进程结束（${code}），未得到完整 PNG`);
    const ready = path.join(cwd, 'verified.png');
    writeFileSync(ready, result, { flag: 'wx' });
    renameSync(ready, target);
    console.log(target);
    return 0;
  } finally {
    if (target) rmSync(cwd, { recursive: true, force: true });
  }
}
