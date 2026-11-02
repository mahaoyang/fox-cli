import fs from 'node:fs';
import { Worker } from 'node:worker_threads';
export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') console.error(`无法读取存储 ${file}: ${error.message}`); return fallback; }
}
export function writeJson(file, value) {
  const temporary = file + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

// Streaming checkpoints serialize off the main thread. Explicit saves still commit
// synchronously and invalidate older checkpoints before they can replace the file.
export function createCheckpointWriter(file) {
  let revision = 0, active = false, next;
  const waiters = [];
  const worker = new Worker(new URL('./checkpoint-serializer.mjs', import.meta.url));
  worker.unref();
  function settle(version) {
    for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].version <= version) waiters.splice(i, 1)[0].resolve();
  }
  function dispatch() {
    if (active || !next) return;
    active = true;
    worker.ref();
    const job = next; next = undefined;
    try { worker.postMessage(job); }
    catch (error) {
      active = false;
      console.error(`无法保存会话检查点: ${error.message}`);
      settle(job.version);
      if (!next) worker.unref();
    }
  }
  worker.on('message', async ({ version, json, error }) => {
    const temporary = `${file}.checkpoint.tmp`;
    try {
      if (error) throw new Error(error);
      if (version !== revision) return;
      await fs.promises.writeFile(temporary, json, { mode: 0o600 });
      // Explicit saves can run while the async write is in progress.
      if (version === revision) fs.renameSync(temporary, file);
      if (version === revision) settle(version);
    } catch (failure) {
      console.error(`无法保存会话检查点: ${failure.message}`);
      if (version === revision) settle(version);
    } finally {
      try { await fs.promises.unlink(temporary); } catch (failure) { if (failure.code !== 'ENOENT') console.error(failure.message); }
      active = false;
      dispatch();
      if (!active) worker.unref();
    }
  });
  worker.on('error', error => {
    console.error(`无法保存会话检查点: ${error.message}`);
    active = false; next = undefined;
    for (const waiter of waiters.splice(0)) waiter.resolve();
    worker.unref();
  });
  return {
    checkpoint(value) {
      const version = ++revision;
      next = { value, version };
      const done = new Promise(resolve => waiters.push({ version, resolve }));
      dispatch();
      return done;
    },
    save(value) {
      ++revision; next = undefined;
      writeJson(file, value);
      settle(revision);
    },
  };
}
