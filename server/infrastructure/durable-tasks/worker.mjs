import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HEARTBEAT_MS, OUTPUT_LIMIT, VERSION, terminal } from './protocol.mjs';
import { writeAtomic } from '../persistence/atomic-file.mjs';

const directory = process.argv[2];
const backend = Number(process.argv[4]);
const record = JSON.parse(fs.readFileSync(path.join(directory, 'task.json'), 'utf8'));
if (record.version !== VERSION || record.hostId !== process.argv[3]) process.exit(2);

let timer, child, stopping = false, killTimer, finished = false;
let output = Buffer.alloc(0), dirty = false;
function snapshot(status, result = {}) {
  writeAtomic(path.join(directory, 'state.json'), JSON.stringify({
    version: VERSION, hostId: record.hostId, status, updatedAt: Date.now(), group: child?.pid, ...result,
  }), terminal(status));
}
function flush() {
  if (!dirty) return;
  writeAtomic(path.join(directory, 'output'), output);
  dirty = false;
}
function capture(chunk) {
  if (chunk.length >= OUTPUT_LIMIT) output = Buffer.from(chunk.subarray(-OUTPUT_LIMIT));
  else output = Buffer.concat([output.subarray(Math.max(0, output.length + chunk.length - OUTPUT_LIMIT)), chunk]);
  dirty = true;
}
function finish(status, result) {
  if (finished) return;
  finished = true;
  clearInterval(timer);
  clearTimeout(killTimer);
  flush();
  snapshot(status, result);
}
function signal(name) {
  if (!child?.pid) return;
  try { process.kill(-child.pid, name); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}
function stop() {
  if (stopping || finished) return;
  stopping = true;
  signal('SIGTERM');
  killTimer = setTimeout(() => signal('SIGKILL'), 4000);
}
// Tasks end with Fox. Reparenting also covers a killed or crashed backend.
const stopRequested = () => process.ppid !== backend || fs.existsSync(path.join(directory, 'stop'));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
snapshot('starting');
if (stopRequested()) {
  finish('stopped');
} else {
  let spec = '';
  for await (const chunk of process.stdin) {
    spec += chunk;
    if (spec.length > 131072) process.exit(2);
  }
  if (!spec) process.exit(2);
  const { command, args, env } = JSON.parse(spec);
  if (stopping || stopRequested()) {
    finish('stopped');
  } else {
    // A separate process group lets this worker stop the launcher and its children.
    child = spawn(command, args, { cwd: record.cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.once('spawn', () => snapshot('running'));
    child.once('error', error => {
      capture(Buffer.from(`无法启动任务 (${error.code || 'spawn error'})\n`));
      finish('failed');
    });
    // Clean up group members when the command leader exits, including ones with inherited pipes.
    child.once('exit', () => signal('SIGKILL'));
    child.once('close', (code, signal) => finish(stopping ? 'stopped' : code === 0 ? 'completed' : 'failed', { code, signal }));
    timer = setInterval(() => {
      if (stopRequested()) stop();
      flush();
      snapshot(stopping ? 'stopping' : 'running');
    }, HEARTBEAT_MS);
  }
}
