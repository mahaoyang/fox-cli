import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { executeDeepseekTool, releaseDeepseekCommands } from '../server/infrastructure/providers/deepseek-tools.mjs';

if (process.platform === 'linux') {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-command-lifecycle-'));
  const controllers = [];
  const pids = [];
  const running = async pid => {
    try {
      const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
      return !['Z', 'X'].includes(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0]);
    } catch { return false; }
  };
  const waitFor = async check => {
    for (let i = 0; i < 200; i++) {
      if (await check()) return;
      await delay(10);
    }
    assert.fail('Timed out waiting for process state');
  };
  const background = async name => {
    const controller = new AbortController(); controllers.push(controller);
    // Ignore TERM to exercise escalation after the launching shell has exited.
    const result = await executeDeepseekTool('run_command', {
      command: `setsid --fork sh -c 'trap "" TERM; echo $$ > ${name}; exec sleep 60' </dev/null >/dev/null 2>&1`,
    }, cwd, controller.signal);
    assert.match(result, /^Exit 0/);
    await waitFor(async () => { try { return !!(await fs.readFile(path.join(cwd, name), 'utf8')).trim(); } catch { return false; } });
    const pid = Number(await fs.readFile(path.join(cwd, name), 'utf8')); pids.push(pid);
    assert(await running(pid));
    return { controller, pid };
  };
  try {
    const first = await background('first.pid');
    const second = await background('second.pid');
    first.controller.abort();
    await waitFor(async () => !await running(first.pid));
    assert(await running(second.pid), 'stopping one turn leaves another turn running');
    releaseDeepseekCommands(second.controller.signal);
    second.controller.abort();
    await delay(400);
    assert(await running(second.pid), 'normal turn completion releases tracking without killing background jobs');

    const owner = new AbortController(); controllers.push(owner);
    const turn = new AbortController(); controllers.push(turn);
    await executeDeepseekTool('run_command', {
      command: "setsid --fork sh -c 'echo $$ > owned.pid; exec sleep 60' </dev/null >/dev/null 2>&1",
    }, cwd, turn.signal, owner.signal);
    await waitFor(async () => { try { return !!(await fs.readFile(path.join(cwd, 'owned.pid'), 'utf8')).trim(); } catch { return false; } });
    const ownedPid = Number(await fs.readFile(path.join(cwd, 'owned.pid'), 'utf8')); pids.push(ownedPid);
    turn.abort();
    await delay(400);
    assert(await running(ownedPid), 'completed reply does not end session background work');
    owner.abort();
    await waitFor(async () => !await running(ownedPid));

    const controller = new AbortController(); controllers.push(controller);
    const pending = executeDeepseekTool('run_command', { command: 'echo ready > foreground.ready; exec sleep 60' }, cwd, controller.signal);
    // Attach rejection handler before aborting, as the adapter does.
    const stopped = assert.rejects(pending, { name: 'AbortError' });
    await waitFor(async () => { try { await fs.access(path.join(cwd, 'foreground.ready')); return true; } catch { return false; } });
    controller.abort();
    await stopped;
    console.log('DeepSeek command lifecycle passed');
  } finally {
    for (const controller of controllers) { controller.abort(); releaseDeepseekCommands(controller.signal); }
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    await fs.rm(cwd, { recursive: true, force: true });
  }
}
