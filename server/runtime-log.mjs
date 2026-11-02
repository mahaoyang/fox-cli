import fs from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 2 * 1024 * 1024;
const ROTATIONS = 3;
const MAX_QUEUE_BYTES = 2 * 1024 * 1024;
const MAX_BATCH_BYTES = 64 * 1024;

// Persist operational diagnostics only. Never pass ACP packets or user prompts here.
export function createRuntimeLog(dataDirectory) {
  const directory = path.join(dataDirectory, 'logs');
  const file = path.join(directory, 'fox-runtime.log');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch {}
  let currentBytes = 0;
  try { currentBytes = fs.statSync(file).size; fs.chmodSync(file, 0o600); } catch {}
  const queue = [];
  let queuedBytes = 0, dropped = 0, draining = false, failed = false;
  const flushWaiters = [];

  function redact(value) {
    return String(value)
      .replace(/\bBearer\s+[^\s"'<>]+/gi, 'Bearer [redacted]')
      .replace(/\b((?:access|refresh)_token|api[_-]?key|client[_-]?secret|password|passwd|authorization|credential)(\s*[=:]\s*)([^\s,;"'<>]+)/gi, '$1$2[redacted]')
      .replace(/\b(?:https?|socks5h?|hysteria2|ss|vmess|vless):\/\/[^\s"'<>]+/gi, '[redacted endpoint]')
      .slice(0, 8192);
  }

  function rotate(incomingBytes) {
    try {
      if (!currentBytes || currentBytes + incomingBytes <= MAX_BYTES) return;
      fs.rmSync(`${file}.${ROTATIONS}`, { force: true });
      for (let index = ROTATIONS - 1; index >= 1; index--) {
        if (fs.existsSync(`${file}.${index}`)) fs.renameSync(`${file}.${index}`, `${file}.${index + 1}`);
      }
      fs.renameSync(file, `${file}.1`);
      currentBytes = 0;
    } catch {}
  }

  function settleFlushes() {
    if (draining || queue.length) return;
    while (flushWaiters.length) flushWaiters.shift()();
  }

  function enqueueDropSummary() {
    if (failed || !dropped || queuedBytes >= MAX_QUEUE_BYTES) return;
    const line = `${JSON.stringify({ at: new Date().toISOString(), source: 'logger', event: 'dropped', count: dropped })}\n`;
    queue.push(line); queuedBytes += Buffer.byteLength(line); dropped = 0;
  }

  async function drain() {
    if (draining || failed) return;
    draining = true;
    try {
      while (queue.length) {
        const batch = [];
        let bytes = 0;
        while (queue.length && (bytes === 0 || bytes < MAX_BATCH_BYTES)) {
          const line = queue.shift();
          const lineBytes = Buffer.byteLength(line);
          queuedBytes -= lineBytes;
          batch.push(line);
          bytes += lineBytes;
        }
        const contents = batch.join('');
        rotate(bytes);
        await fs.promises.appendFile(file, contents, { mode: 0o600 });
        currentBytes += bytes;
      }
    } catch {
      // Logging must not affect chat processing. Stop retrying after a disk error.
      failed = true;
      queue.length = 0;
      queuedBytes = 0;
    } finally {
      draining = false;
      settleFlushes();
      if (queue.length && !failed) void drain();
    }
  }

  const timer = setInterval(() => {
    enqueueDropSummary();
    void drain();
  }, 100);
  timer.unref();

  function logRuntime(event) {
    if (failed) return;
    try {
      const safe = { at: new Date().toISOString() };
      for (const [key, value] of Object.entries(event || {})) {
        if (value === undefined || value === null) continue;
        safe[key] = typeof value === 'string' ? redact(value) : value;
      }
      const line = `${JSON.stringify(safe)}\n`;
      const bytes = Buffer.byteLength(line);
      if (queuedBytes + bytes > MAX_QUEUE_BYTES) { dropped++; return; }
      queue.push(line); queuedBytes += bytes;
      if (queuedBytes >= MAX_BATCH_BYTES) void drain();
    } catch {}
  }

  logRuntime.flush = () => {
    enqueueDropSummary();
    if (failed || (!draining && !queue.length)) return Promise.resolve();
    return new Promise(resolve => { flushWaiters.push(resolve); void drain(); });
  };
  return logRuntime;
}
