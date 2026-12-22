import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { packFiles } from '../scripts/pack-files.mjs';

// A packaged backend runs from the pack alone, and serves the same page as the loose files would.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-pack-'));
const project = path.resolve(import.meta.dirname, '..');
let child;
try {
  for (const item of ['server.mjs', 'server', 'shared', 'public', 'vendor']) await fs.cp(path.join(project, item), path.join(root, item), { recursive: true });
  await fs.writeFile(path.join(root, 'package.json'), '{"type":"module","version":"0.0.0"}');
  const names = await packFiles(root);
  assert.ok(names.includes('server/bootstrap/start.mjs') && names.includes('public/app.js') && !names.some(name => name.startsWith('public/flags/')));
  // Without these on disk, only the pack can provide them.
  for (const name of ['server/bootstrap/start.mjs', 'server/transport/index.mjs', 'shared/policies/providers.js', 'public/app.js']) await fs.rm(path.join(root, name));
  child = spawn(process.execPath, [path.join(root, 'server.mjs')], { env: { ...process.env, FOX_DATA_DIR: path.join(root, 'data'), FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', HOST: '127.0.0.1', PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((resolve, reject) => {
    child.once('exit', code => reject(new Error('backend exited: ' + code)));
    child.stdout.on('data', data => { const match = /FOX_READY:(\d+)/.exec(data); if (match) resolve(match[1]); });
  });
  const base = `http://127.0.0.1:${port}`;
  for (const [url, file, type] of [['/', 'public/index.html', 'text/html'], ['/app.js', 'public/app.js', 'text/javascript'], ['/shared/policies/providers.js', 'shared/policies/providers.js', 'text/javascript'], ['/icons.svg', 'public/icons.svg', 'image/svg+xml'], ['/flags/cn.svg', 'public/flags/cn.svg', 'image/svg+xml']]) {
    const response = await fetch(base + url);
    assert.equal(response.status, 200, url);
    assert.ok(response.headers.get('content-type').startsWith(type), `${url}: ${response.headers.get('content-type')}`);
    assert.equal(await response.text(), await fs.readFile(path.join(project, file), 'utf8'), url);
    assert.equal((await fetch(base + url, { headers: { 'if-none-match': response.headers.get('etag') } })).status, 304, url);
  }
  assert.equal((await fetch(base + '/missing.js')).status, 404);
  console.log('PASS: packed backend modules and page files load without their loose copies, with revalidation');
} finally { child?.kill(); if (child?.exitCode === null) await new Promise(resolve => child.once('exit', resolve)); await fs.rm(root, { recursive: true, force: true }); }
