import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
const child = spawn(process.execPath, ['server.mjs'], {
  stdio:'inherit',
  env:{...process.env, PORT:process.env.PORT || '4177', FOX_DATA_DIR:process.env.FOX_DATA_DIR || path.join(os.homedir(), '.fox-cli-manager-dev')}
});
child.once('exit', (code, signal) => { if (signal) process.kill(process.pid, signal); else process.exitCode = code; });
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => child.kill(signal));
