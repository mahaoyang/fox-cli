import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
const destination = path.resolve('.desktop/backend');
await fs.rm(destination, { recursive: true, force: true });
await fs.mkdir(destination, { recursive: true });
for (const item of ['server.mjs', 'runtimes.mjs', 'simulation.mjs', 'proxy-tools.mjs', 'server', 'shared', 'public']) await fs.cp(item, path.join(destination, item), { recursive: true });
await fs.writeFile(path.join(destination, 'package.json'), JSON.stringify({ type: 'module', version: JSON.parse(await fs.readFile('package.json', 'utf8')).version }));

// Native Linux runs the backend with Electron's Node runtime; only Windows/WSL needs this binary.
if (!process.argv.includes('--linux')) {
  // WSL mode has its own Linux runtime and does not depend on the distro's Node install.
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Windows 双模式包请在 Linux x64 中构建');
  await fs.copyFile(process.execPath, path.join(destination, 'node-linux'));
  await fs.chmod(path.join(destination, 'node-linux'), 0o755);
  // The bundled Node binary includes a large ELF symbol table even after its
  // debug sections are removed. None of those symbols are needed at runtime.
  execFileSync('strip', ['--strip-unneeded', path.join(destination, 'node-linux')]);
}
