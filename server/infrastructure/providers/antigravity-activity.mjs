import { readFile, readdir } from 'node:fs/promises';

// With --process-per-session the front has one ACP worker. Linux records
// children on the thread that spawned them, which need not be the main thread.
async function findWorker(front) {
  const root = `/proc/${front}/task`;
  const threads = await readdir(root);
  const children = await Promise.all(threads.map(thread => readFile(`${root}/${thread}/children`, 'utf8')));
  const pids = [...new Set(children.join(' ').match(/\d+/g))];
  if (pids.length !== 1) return;
  const args = (await readFile(`/proc/${pids[0]}/cmdline`, 'utf8')).split('\0');
  if (args[1] === 'acp' && args.includes('--worker')) return pids[0];
}

// On AGY 1.6.4 idle timers and cache sync produced paired reads/writes
// (up to 45 KiB in a sample). A stream produced many more reads than writes.
// Treat a large burst as activity even when it was immediately persisted.
export function workerActivity(previous, current) {
  const bytes = current.bytes - previous.bytes;
  const reads = current.reads - previous.reads;
  const writes = current.writes - previous.writes;
  if (![bytes, reads, writes].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  return bytes >= 64 * 1024 || (bytes >= 1024 && reads - writes >= 12);
}

export function antigravityActivity(front) {
  if (process.platform !== 'linux' || !front) return;
  let pid, previous;
  return async () => {
    const worker = await findWorker(front);
    if (!worker || (pid && pid !== worker)) return;
    pid = worker;
    const io = await readFile(`/proc/${pid}/io`, 'utf8');
    const current = {
      bytes: Number(/^rchar: (\d+)/m.exec(io)?.[1]),
      reads: Number(/^syscr: (\d+)/m.exec(io)?.[1]),
      writes: Number(/^syscw: (\d+)/m.exec(io)?.[1]),
    };
    const active = previous ? workerActivity(previous, current) : undefined;
    previous = current;
    return active;
  };
}
