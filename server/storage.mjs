import fs from 'node:fs';
export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') console.error(`无法读取存储 ${file}: ${error.message}`); return fallback; }
}
export function writeJson(file, value) {
  const temporary = file + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

// Streaming checkpoints must not block CLI stdout or HTTP event delivery.
// Explicit saves invalidate older checkpoints before they can replace the file.
export function createCheckpointWriter(file) {
  let revision = 0, running = false, next;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (next) {
        const { value, version } = next; next = undefined;
        const temporary = `${file}.checkpoint.tmp`;
        try {
          await fs.promises.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
          // No await between checking the revision and committing the checkpoint.
          if (version === revision) fs.renameSync(temporary, file);
        } catch (error) {
          console.error(`无法保存会话检查点: ${error.message}`);
        } finally {
          try { await fs.promises.unlink(temporary); } catch (error) { if (error.code !== 'ENOENT') console.error(error.message); }
        }
      }
    } finally { running = false; }
  }
  return {
    checkpoint(value) { next = { value, version: ++revision }; return drain(); },
    save(value) { ++revision; next = undefined; writeJson(file, value); },
  };
}
