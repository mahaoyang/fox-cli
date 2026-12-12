import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const data = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-runtime-api-'));
let child, exited;
try {
  const home = await fs.realpath(data);
  const bin = path.join(home, '.local', 'bin');
  const codex = path.join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex');
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(codex, '#!/bin/sh\necho 1.2.3\n', { mode: 0o700 });
  // The production resolver uses the OS account's home as a fallback to PATH.
  // Override both lookup paths so the uninstall can only affect the fixture.
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    import os from 'node:os';
    os.userInfo = () => ({ homedir: ${JSON.stringify(home)} });
  `);
  child = spawn(process.execPath, ['--import', preload, 'server.mjs'], {
    env: { ...process.env, FOX_DATA_DIR: data, FOX_DESKTOP: '0', FOX_HOME_MODE: 'isolated', PATH: bin, PORT: '0', HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = once(child, 'exit');
  child.stderr.pipe(process.stderr);
  const port = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Backend startup timeout')), 10000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.stdout.on('data', chunk => {
      const match = String(chunk).match(/FOX_READY:(\d+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const call = async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/runtimes${route}`, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: response.status, body: await response.json() };
  };
  assert.ok((await call('')).body.runtimes.every(item => item.versions.length === 0 && !item.current));
  assert.equal((await call('/cleanup', { kind: 'versions' })).body.cleaned, 0);
  assert.equal((await call('/cleanup', { kind: 'packages' })).body.cleaned, 0);
  assert.equal((await call('/cleanup', { kind: '../profiles' })).status, 500);
  const cache = path.join(data, 'runtimes/codex/.download-test');
  await fs.mkdir(cache, { recursive: true });
  await fs.writeFile(path.join(cache, 'package.zip'), 'partial');
  assert.equal((await call('/cleanup', { kind: 'packages' })).body.cleaned, 1);
  const uninstall = await call('/codex/uninstall', {});
  assert.equal(uninstall.status, 200, uninstall.body.error);
  await assert.rejects(fs.access(codex), { code: 'ENOENT' });
  assert.ok((await call('')).body.runtimes.every(item => item.versions.length === 0 && !item.current));
  assert.deepEqual((await fs.readdir(path.join(data, 'runtimes'))).filter(name => name !== 'versions.json'), []);
  child.kill('SIGTERM'); await exited; child = null;
  console.log('PASS: runtime cleanup/uninstall API, validation and lazy startup without managed components');
} finally {
  if (child) { child.kill('SIGTERM'); await exited; }
  await fs.rm(data, { recursive: true, force: true });
}
