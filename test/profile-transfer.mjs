import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exportProfile, validateProfileBundle, restoreProfile } from '../server/infrastructure/files/profile-transfer.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-profile-transfer-'));
const relative = '.local/share/kiro-cli/data.sqlite3';
function create(home) {
  const file = path.join(home, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE auth_kv(key TEXT PRIMARY KEY,value TEXT);');
  db.exec('CREATE TABLE migrations(id INTEGER PRIMARY KEY,version INTEGER NOT NULL,migration_time INTEGER NOT NULL); INSERT INTO migrations VALUES(1,1,0); CREATE TABLE history(command TEXT);');
  return db;
}
const initialize = async home => { const db = create(home); db.close(); };
const credentials = [{ key: 'kirocli:odic:token', value: '{"access_token":"test"}' }, { key: 'kirocli:odic:device-registration', value: 'registration' }];
function read(home) {
  const db = new DatabaseSync(path.join(home, relative));
  try {
    assert.ok(db.prepare('SELECT 1 FROM migrations LIMIT 1').get());
    return db.prepare('SELECT key,value FROM auth_kv ORDER BY key').all().map(row => ({ ...row }));
  } finally { db.close(); }
}
try {
  const source = path.join(root, 'source');
  const db = create(source);
  for (const row of credentials) db.prepare('INSERT INTO auth_kv VALUES(?,?)').run(row.key, row.value);
  db.exec("INSERT INTO history VALUES('private history')"); db.close();
  const bundle = { format: 'fox-cli-profiles', version: 1, profiles: [exportProfile({ name: 'Kiro', provider: 'kiro' }, source)] };
  const [profile] = validateProfileBundle(JSON.parse(JSON.stringify(bundle)));
  const target = path.join(root, 'target'); fs.mkdirSync(target);
  await restoreProfile(profile, target, initialize);
  assert.deepEqual(read(target), [...credentials].sort((a,b) => a.key.localeCompare(b.key)));
  const targetDb = new DatabaseSync(path.join(target, relative));
  assert.equal(targetDb.prepare('SELECT count(*) AS n FROM history').get().n, 0); targetDb.close();
  const failed = path.join(root, 'failed'); fs.mkdirSync(failed);
  await assert.rejects(restoreProfile(profile, failed, async () => { throw new Error('initialization failed'); }), /initialization failed/);
  assert.deepEqual(fs.readdirSync(failed), []);
  const codex = path.join(root, 'codex');
  await restoreProfile({ provider: 'codex', files: { 'auth.json': '{}' } }, codex);
  assert.equal(fs.readFileSync(path.join(codex, '.codex/auth.json'), 'utf8'), '{}');
  console.log('PASS: Kiro credential roundtrip, native initialization, initialization failure cleanup, Codex unchanged');
} finally { fs.rmSync(root, { recursive: true, force: true }); }

const { createZip, readZip } = await import('../server/infrastructure/files/zip.mjs');
const configBytes = Buffer.from('fox config '.repeat(100));
const configZip = createZip([{ name: 'profiles.json', data: configBytes }]);
assert.deepEqual(readZip(configZip), [{ name: 'profiles.json', data: configBytes }]);
assert.throws(() => readZip(configZip, { maxBytes: configBytes.length - 1 }), /ZIP 解压大小超出限制/);
const damagedZip = Buffer.from(configZip);
const directoryOffset = damagedZip.readUInt32LE(damagedZip.length - 6);
damagedZip.writeUInt32LE(0, directoryOffset + 16);
assert.throws(() => readZip(damagedZip), /ZIP 文件校验失败/);
