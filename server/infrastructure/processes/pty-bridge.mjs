import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pty-helper.py');
const MAX_HISTORY_BYTES = 256 * 1024;

function writeSse(res, event, payload) {
  if (!res || res.destroyed || res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

export function createPtyBridge() {
  const sessions = new Map();

  function getOrCreateEntry(id) {
    let entry = sessions.get(id);
    if (!entry) {
      entry = {
        child: null,
        subscribers: new Set(),
        chunks: [],
        bytes: 0,
        meta: { alive: false, exitCode: null, binary: null, cwd: null, cols: 120, rows: 30 },
      };
      sessions.set(id, entry);
    }
    return entry;
  }

  function broadcast(entry, event, payload) {
    for (const res of entry.subscribers) writeSse(res, event, payload);
  }

  function appendHistory(entry, buf) {
    entry.chunks.push(buf);
    entry.bytes += buf.length;
    while (entry.bytes > MAX_HISTORY_BYTES && entry.chunks.length > 1) {
      const dropped = entry.chunks.shift();
      entry.bytes -= dropped.length;
    }
  }

  function stopChild(entry) {
    const child = entry.child;
    if (!child) return;
    entry.child = null;
    try { child.stdin?.end(); } catch {}
    try { child.kill('SIGTERM'); } catch {}
    entry.meta.alive = false;
  }

  function start(id, { binary, args = [], env = {}, unsetEnv = [], cwd, cols = 120, rows = 30 }) {
    if (process.platform === 'win32') {
      throw new Error('原生黑框模式当前仅支持 WSL / Linux 工具链，请在设置中切换到 WSL 工具链');
    }
    const entry = getOrCreateEntry(id);
    stopChild(entry);
    entry.chunks = [];
    entry.bytes = 0;
    const resolvedCwd = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
    const spec = {
      argv: [binary, ...args],
      cwd: resolvedCwd,
      cols: Math.max(10, Number(cols) || 120),
      rows: Math.max(2, Number(rows) || 30),
      env,
      unsetEnv,
    };
    const child = spawn('python3', [HELPER_PATH], {
      cwd: resolvedCwd,
      env: { ...process.env, FOX_PTY_SPEC: JSON.stringify(spec) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    entry.child = child;
    entry.meta = {
      alive: true,
      exitCode: null,
      binary,
      cwd: resolvedCwd,
      cols: spec.cols,
      rows: spec.rows,
      startedAt: Date.now(),
    };
    broadcast(entry, 'started', entry.meta);

    const onOutput = chunk => {
      if (entry.child !== child) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      appendHistory(entry, buf);
      broadcast(entry, 'data', { data: buf.toString('base64') });
    };
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onOutput);
    child.on('error', error => {
      if (entry.child !== child) return;
      const msg = Buffer.from(`\r\n[Fox Terminal Error] ${error.message}\r\n`, 'utf8');
      appendHistory(entry, msg);
      broadcast(entry, 'data', { data: msg.toString('base64') });
    });
    child.on('exit', (code, signal) => {
      if (entry.child !== child) return;
      entry.child = null;
      entry.meta.alive = false;
      entry.meta.exitCode = code ?? (signal ? 1 : 0);
      broadcast(entry, 'exit', { code: entry.meta.exitCode, signal: signal || null });
    });
    return entry.meta;
  }

  function write(id, data) {
    const entry = sessions.get(id);
    if (!entry?.child?.stdin?.writable) return false;
    const encoded = Buffer.from(String(data ?? ''), 'utf8').toString('base64');
    entry.child.stdin.write(`${JSON.stringify({ type: 'data', data: encoded })}\n`);
    return true;
  }

  function resize(id, cols, rows) {
    const entry = sessions.get(id);
    if (!entry) return false;
    entry.meta.cols = Math.max(10, Number(cols) || 120);
    entry.meta.rows = Math.max(2, Number(rows) || 30);
    if (!entry.child?.stdin?.writable) return false;
    entry.child.stdin.write(`${JSON.stringify({ type: 'resize', cols: entry.meta.cols, rows: entry.meta.rows })}\n`);
    return true;
  }

  function signal(id, name = 'SIGINT') {
    const entry = sessions.get(id);
    if (!entry?.child?.stdin?.writable) return false;
    entry.child.stdin.write(`${JSON.stringify({ type: 'signal', signal: name })}\n`);
    return true;
  }

  function stop(id) {
    const entry = sessions.get(id);
    if (!entry) return false;
    stopChild(entry);
    broadcast(entry, 'exit', { code: 0, signal: 'SIGTERM' });
    return true;
  }

  function status(id) {
    const entry = sessions.get(id);
    return entry ? { ...entry.meta } : { alive: false, exitCode: null, binary: null, cwd: null, cols: 120, rows: 30 };
  }

  function attach(req, res, id) {
    const entry = getOrCreateEntry(id);
    req.socket.setNoDelay(true);
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    });
    res.flushHeaders();
    entry.subscribers.add(res);
    writeSse(res, 'ready', {
      meta: entry.meta,
      history: entry.chunks.length ? Buffer.concat(entry.chunks).toString('base64') : '',
    });
    req.on('close', () => {
      entry.subscribers.delete(res);
    });
  }

  function dispose() {
    for (const entry of sessions.values()) {
      stopChild(entry);
      for (const res of entry.subscribers) {
        try { res.end(); } catch {}
      }
      entry.subscribers.clear();
    }
    sessions.clear();
  }

  return { start, write, resize, signal, stop, status, attach, dispose };
}
