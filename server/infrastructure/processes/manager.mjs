import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Each managed command owns a process group, including MCP/tool descendants.
export function createProcessManager(data) {
  const root = path.join(data, 'processes');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const identity = pid => {
    if (process.platform === 'win32') { try { process.kill(pid, 0); return String(pid); } catch { return null; } }
    try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19]; } catch { return null; }
  };
  function killGroup(pid, signal) { try { if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); else process.kill(-pid, signal); } catch {} }
  for (const file of fs.readdirSync(root)) {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
      if (identity(record.owner) === record.ownerIdentity) continue;
      if (identity(record.pid) === record.identity) killGroup(record.pid, 'SIGKILL');
      fs.rmSync(path.join(root, file), { force: true });
    } catch {}
  }
  const children = new Set();
  function managedSpawn(command, args, options = {}) {
    const child = spawn(command, args, { windowsHide: true, ...options, detached: process.platform === 'linux' });
    if (!child.pid) return child;
    children.add(child);
    const file = path.join(root, `${process.pid}-${child.pid}.json`);
    const record = { owner: process.pid, ownerIdentity: identity(process.pid), pid: child.pid, identity: identity(child.pid) };
    fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
    let escalation;
    child.kill = (signal = 'SIGTERM') => {
      if (!children.has(child)) return false;
      killGroup(child.pid, signal);
      if (signal === 'SIGTERM' && process.platform === 'linux' && !escalation) {
        escalation = setTimeout(() => child.kill('SIGKILL'), 3000);
        escalation.unref();
      }
      return true;
    };
    child.once('exit', () => {
      clearTimeout(escalation);
      // Kill remaining tools even when the group leader has already exited.
      killGroup(child.pid, 'SIGKILL'); children.delete(child); fs.rmSync(file, { force: true });
    });
    return child;
  }
  // Survives an abrupt backend exit (including SIGKILL), then reaps its groups.
  const watcher = process.platform === 'linux' ? spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    const root = ${JSON.stringify(root)}, owner = ${process.pid}, expected = ${JSON.stringify(identity(process.pid))};
    const identity = pid => { try { return fs.readFileSync('/proc/'+pid+'/stat','utf8').split(') ').at(-1).split(' ')[19]; } catch { return null; } };
    process.stdin.resume();
    process.stdin.once('end', () => {
      for (const file of fs.readdirSync(root)) { try {
        const r = JSON.parse(fs.readFileSync(root+'/'+file,'utf8'));
        if (r.owner !== owner || r.ownerIdentity !== expected) continue;
        if (identity(r.pid) === r.identity) { try { process.kill(-r.pid, 'SIGKILL'); } catch {} }
        fs.rmSync(root+'/'+file,{force:true});
      } catch {} }
      process.exit(0);
    });
  `], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }) : null;
  watcher?.unref(); watcher?.stdin.unref();
  // A private pipe closes even after a forced backend exit; no shell or WSL involved.
  const windowsWatcher = process.platform === 'win32' ? spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { execFileSync } from 'node:child_process';
    const root = ${JSON.stringify(root)}, owner = ${process.pid};
    process.stdin.resume();
    process.stdin.once('end', () => {
      for (const file of fs.readdirSync(root)) { try {
        const r = JSON.parse(fs.readFileSync(root+'/'+file,'utf8'));
        if (r.owner !== owner) continue;
        try { execFileSync('taskkill.exe', ['/PID', String(r.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
        fs.rmSync(root+'/'+file, { force: true });
      } catch {} }
      process.exit(0);
    });
  `], { windowsHide: true, stdio: ['pipe','ignore','ignore'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }) : null;
  windowsWatcher?.unref(); windowsWatcher?.stdin.unref();
  async function shutdown() {
    for (const child of children) child.kill();
    await new Promise(resolve => setTimeout(resolve, 300));
    for (const child of children) child.kill('SIGKILL');
  }
  return { spawn: managedSpawn, shutdown };
}
