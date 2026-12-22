import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const LAUNCHER = fileURLToPath(new URL('./launcher.mjs', import.meta.url));

// Writes the fixed command agents call, and the marker that makes the bridge
// refuse online commands that bypass it. Rewritten whenever the app moves.
export function ensureHostEntry(DATA) {
  const homeDir = path.join(DATA, 'channel-bridge');
  const entry = path.join(homeDir, IS_WIN ? 'fox-channel.cmd' : 'fox-channel');
  const quoted = [process.execPath, LAUNCHER, ROOT, DATA].map(value => IS_WIN
    ? `"${value.replace(/[\\/]+$/, '')}"` : `'${value.replaceAll("'", "'\\''")}'`).join(' ');
  const script = IS_WIN ? `@echo off\r\n${quoted} %*\r\n` : `#!/bin/sh\nexec ${quoted} "$@"\n`;
  fs.mkdirSync(homeDir, { recursive: true });
  for (const [file, content] of [[entry, script], [path.join(homeDir, 'host-managed'), entry]]) {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content) fs.writeFileSync(file, content);
  }
  if (!IS_WIN) fs.chmodSync(entry, 0o755);
  return entry;
}
