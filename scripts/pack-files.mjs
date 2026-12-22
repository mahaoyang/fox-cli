import fs from 'node:fs/promises';
import path from 'node:path';
import { PACK_FILE } from '../server/bootstrap/file-pack.mjs';

// Everything read while the app opens: backend modules, shared code and the page's text files.
const wanted = name => /^(server|shared|vendor)\/.*\.m?js$/.test(name) || (/^public\/.*\.(js|css|html|svg)$/.test(name) && !name.startsWith('public/flags/'));

export async function packFiles(root) {
  const names = (await fs.readdir(root, { recursive: true })).map(name => name.replaceAll(path.sep, '/')).filter(wanted).sort();
  const entries = await Promise.all(names.map(async name => [name, await fs.readFile(path.join(root, name), 'utf8')]));
  await fs.writeFile(path.join(root, PACK_FILE), JSON.stringify(Object.fromEntries(entries)));
  return names;
}
