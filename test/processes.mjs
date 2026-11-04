import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Exercise the private guardian pipe after a backend SIGKILL, with a real descendant.
if (process.platform !== 'linux') {
  console.log('SKIP process guardian: Linux test');
} else {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-processes-'));
  const module = new URL('../server/infrastructure/processes/manager.mjs', import.meta.url).href;
  const backend = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createProcessManager } from ${JSON.stringify(module)};
    const manager = createProcessManager(${JSON.stringify(directory)});
    const child = manager.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    console.log(child.pid);
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [chunk] = await once(backend.stdout, 'data');
    const pid = Number(String(chunk).trim());
    assert.ok(pid > 0);
    backend.kill('SIGKILL');
    await once(backend, 'exit');
    const running = async () => {
      try { return !(await fs.readFile(`/proc/${pid}/stat`, 'utf8')).split(') ').at(-1).startsWith('Z '); }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    };
    const deadline = Date.now() + 5000;
    while (await running() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(await running(), false, 'guardian must terminate the orphan group');
    assert.deepEqual(await fs.readdir(path.join(directory, 'processes')), []);
    console.log('PASS process guardian reaps orphan group and records after backend SIGKILL');
  } finally {
    backend.kill('SIGKILL');
    await fs.rm(directory, { recursive: true, force: true });
  }
}
