import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const destination = path.resolve('.desktop/backend');
await fs.rm(destination, { recursive: true, force: true });
await fs.mkdir(destination, { recursive: true });
for (const item of ['server.mjs', 'runtimes.mjs', 'simulation.mjs', 'proxy-tools.mjs', 'server', 'shared', 'public', 'vendor']) await fs.cp(item, path.join(destination, item), { recursive: true });
await fs.writeFile(path.join(destination, 'package.json'), JSON.stringify({ type: 'module', version: JSON.parse(await fs.readFile('package.json', 'utf8')).version }));

// Native Linux runs the backend with Electron's Node runtime; only Windows/WSL needs this binary.
if (!process.argv.includes('--linux')) {
  // WSL mode has its own Linux runtime and does not depend on the distro's Node install.
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Windows 双模式包请在 Linux x64 中构建');
  const digest = createHash('sha256').update(await fs.readFile(process.execPath)).digest('hex');
  const cacheRoot = path.resolve('.desktop/runtime-cache');
  const cache = path.join(cacheRoot, digest, 'node-linux');
  try {
    await fs.access(cache);
  } catch {
    await fs.mkdir(path.dirname(cache), { recursive: true });
    const temporary = cache + '.' + process.pid + '.tmp';
    try {
      await fs.copyFile(process.execPath, temporary);
      execFileSync('strip', ['--strip-unneeded', temporary]);
      await fs.chmod(temporary, 0o755);
      await fs.rename(temporary, cache);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  for (const entry of await fs.readdir(cacheRoot).catch(() => [])) {
    if (entry !== digest) await fs.rm(path.join(cacheRoot, entry), { recursive: true, force: true });
  }
  await fs.copyFile(cache, path.join(destination, 'node-linux'));
  await fs.chmod(path.join(destination, 'node-linux'), 0o755);
}
