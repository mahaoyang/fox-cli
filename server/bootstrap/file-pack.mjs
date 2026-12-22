import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The installed backend sits on the Windows disk but runs in WSL, where opening hundreds of small files takes
// seconds. Packaging also writes them into one file (scripts/prepare-desktop.mjs). Modules keep their own URLs, so
// nothing else can tell the difference; whatever is not in the pack is read from disk, as in development.
export const PACK_FILE = 'files.pack.json';

export function openFilePack(root) {
  let files;
  try { files = JSON.parse(fs.readFileSync(path.join(root, PACK_FILE), 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') console.error('安装包文件合集无法读取，改为逐个读取：', error.message);
    return new Map();
  }
  const modules = new Map(), assets = new Map();
  for (const [name, source] of Object.entries(files)) {
    const file = path.join(root, name);
    if (!name.startsWith('public/')) modules.set(pathToFileURL(file).href, source);
    if (/^(public|shared)\//.test(name)) {
      const body = Buffer.from(source);
      assets.set(file, { body, etag: `W/"${createHash('sha256').update(body).digest('hex').slice(0, 24)}"` });
    }
  }
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('.') && context.parentURL) {
        const url = new URL(specifier, context.parentURL).href;
        if (modules.has(url)) return { url, format: 'module', shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      return modules.has(url) ? { format: 'module', source: modules.get(url), shortCircuit: true } : next(url, context);
    },
  });
  return assets;
}
