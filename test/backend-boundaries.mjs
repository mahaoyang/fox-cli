import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { checkAccess } from '../server/transport/access.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson } from '../server/infrastructure/persistence/json.mjs';
import { createHttpHandler } from '../server/transport/index.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-boundaries-'));
try {
  const file = path.join(dir, 'data.json');
  assert.deepEqual(readJson(file, []), []);
  fs.writeFileSync(file, '{broken');
  assert.throws(() => readJson(file, []), /无法读取存储/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  for (const name of ['instances.json', 'sessions.json', 'settings.json']) {
    const data = path.join(dir, name.replace('.json', ''));
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, name), '{broken');
    const result = spawnSync(process.execPath, ['server.mjs'], { env: { ...process.env, FOX_DESKTOP: '0', FOX_DATA_DIR: data, PORT: '0' }, timeout: 5000 });
    assert.notEqual(result.status, 0);
    assert.match(String(result.stderr), /无法读取存储/);
    assert.equal(fs.readFileSync(path.join(data, name), 'utf8'), '{broken');
  }
  assert.equal(checkAccess({ headers: { host: 'evil.example' } }, null).status, 403);
  assert.equal(checkAccess({ headers: { host: 'localhost', 'sec-fetch-site': 'cross-site' } }, null).status, 403);
  const server = http.createServer(createHttpHandler({ accessToken: 'secret', queries: { state: () => ({ instances: [] }) } }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(origin + '/api/state')).status, 401);
    assert.equal((await fetch(origin + '/api/state', { headers: { 'X-Fox-Token': 'secret' } })).status, 200);
    assert.equal((await fetch(origin + '/api/state', { headers: { 'X-Fox-Token': 'secret', Origin: 'https://evil.example' } })).status, 403);
    await new Promise((resolve, reject) => {
      const req = http.get(origin, { headers: { Host: '[' } }, res => { assert.equal(res.statusCode, 400); res.resume(); res.on('end', resolve); });
      req.on('error', reject);
    });
    assert.equal((await fetch(origin + '/api/state', { headers: { 'X-Fox-Token': 'secret' } })).status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('backend boundary checks passed');
