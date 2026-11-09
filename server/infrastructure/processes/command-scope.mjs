import fsSync from 'node:fs';

function signalCommandProcesses(child, marker, signal) {
  if (process.platform === 'win32') {
    try { child.kill(signal); } catch {}
    return;
  }
  // On Linux, completed shells are covered by their inherited marker below.
  // Avoid signalling a stale process-group ID after a PID has been reused.
  if (process.platform !== 'linux' || (child.exitCode === null && child.signalCode === null)) {
    try { process.kill(-child.pid, signal); } catch {}
  }
  // Commands such as `setsid --fork` deliberately leave the original process
  // group. On Linux, find descendants by the unique inherited environment
  // marker so stopping a DeepSeek turn also stops those detached processes.
  if (process.platform !== 'linux') return;
  let entries;
  try { entries = fsSync.readdirSync('/proc'); } catch { return; }
  const needle = Buffer.from(`FOX_DEEPSEEK_COMMAND_SCOPE=${marker}\0`);
  for (const entry of entries) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const environment = fsSync.readFileSync(`/proc/${entry}/environ`);
      if (environment.includes(needle)) process.kill(Number(entry), signal);
    } catch {}
  }
}

// A turn can launch background jobs and then run more tools. Keep all command
// scopes cancellable until the turn finishes, including shells that already exited.
const commandScopes = new WeakMap();

export function trackCommand(signal, child, marker) {
  let scope = commandScopes.get(signal);
  if (!scope) {
    const commands = [];
    const abort = () => {
      releaseDeepseekCommands(signal);
      const terminate = signalName => {
        for (const command of commands) signalCommandProcesses(command.child, command.marker, signalName);
      };
      terminate('SIGTERM');
      setTimeout(() => terminate('SIGKILL'), 300).unref?.();
    };
    scope = { commands, abort };
    commandScopes.set(signal, scope);
    signal.addEventListener('abort', abort, { once: true });
  }
  scope.commands.push({ child, marker });
  if (signal.aborted) scope.abort();
}

export function releaseDeepseekCommands(signal) {
  const scope = commandScopes.get(signal);
  if (!scope) return;
  signal.removeEventListener('abort', scope.abort);
  commandScopes.delete(signal);
}

