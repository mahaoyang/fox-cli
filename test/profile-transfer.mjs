import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exportProfile, validateProfileBundleHeader, validateProfileEntry, restoreProfile } from '../server/infrastructure/files/profile-transfer.mjs';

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
  const [profile] = validateProfileBundleHeader(JSON.parse(JSON.stringify(bundle))).map(validateProfileEntry);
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

// Verify HTTP body status codes, application-layer ZIP config transfer (async toolSettings + malformed JSON -> 400), and radar URL boundary checks.
const { Readable } = await import('node:stream');
const { body: parseHttpBody, readRawBody } = await import('../server/transport/http.mjs');
await assert.rejects(readRawBody(Readable.from([Buffer.alloc(32)]), 16), { status: 413, code: 'payload_too_large' });
await assert.rejects(parseHttpBody(Readable.from([Buffer.from('{broken')])), { status: 400, code: 'invalid_json' });

const { createAccountRegistrationActions } = await import('../server/application/profiles/registration-actions.mjs');
let savedRadarText = '';
const asyncToolSettings = new Map([
  ['github-radar-config', {
    read: async () => ({ configured: true }),
    export: async () => ({ baseUrl: 'https://example.com/radar/', username: 'u', password: 'p' }),
    import: async ({ text }) => { savedRadarText = text; },
  }],
]);
const regActions = createAccountRegistrationActions({
  createZip,
  readZip,
  toolSettings: asyncToolSettings,
  instances: new Map(),
  importingProfiles: new Set(),
  loginProcesses: new Map(),
});
const zipExportRes = await regActions({ operation: 'export-profiles', query: new URLSearchParams('format=zip') });
assert.equal(zipExportRes.status, 200);
assert.ok(zipExportRes.value.zip instanceof Uint8Array);
const zipImportRes = await regActions({ operation: 'import-profiles', input: { zipBuffer: zipExportRes.value.zip, maxBytes: 1_000_000 } });
assert.equal(zipImportRes.status, 201);
assert.equal(zipImportRes.value.cloudImported, 1);
assert.equal(JSON.parse(savedRadarText).username, 'u');

const brokenJsonZip = createZip([{ name: 'profiles.json', data: Buffer.from('{broken') }]);
const brokenRes = await regActions({ operation: 'import-profiles', input: { zipBuffer: brokenJsonZip, maxBytes: 1_000_000 } });
assert.equal(brokenRes.status, 400);

const { resolveRadarTargetUrl } = await import('../server/infrastructure/components/github-radar-auth.mjs');
assert.equal(resolveRadarTargetUrl('github', 'https://example.com/ops/radar/').url.href, 'https://example.com/ops/radar/github/report.md');
for (const unsafe of ['https://evil.example/github/report.md', '//evil.example/x', '../secret', '/../../etc/passwd', 'github\\..\\secret']) {
  assert.throws(() => resolveRadarTargetUrl(unsafe, 'https://example.com/ops/radar/'));
}
console.log('PASS: HTTP 400/413 guards, application-layer async config ZIP roundtrip, and radar URL boundary checks');

{
  const { resolveRadarAuth, readRadarResponse, radarHttpsOptions } = await import('../server/infrastructure/components/github-radar-auth.mjs');
  const { createGithubRadarComponent } = await import('../server/infrastructure/components/github-radar.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-radar-'));
  try {
    const settings = createGithubRadarComponent({DATA: dir}).settings;
    const empty = resolveRadarAuth({ env: { RADAR_USERNAME: 'test', RADAR_PASSWORD: 'test' } });
    assert.equal(empty.configured, false);
    assert.equal(empty.baseUrl, '');
    const config = { baseUrl: 'https://example.org/radar/', username: 'test', password: 'test', serverIp: '192.0.2.1' };
    assert.throws(() => settings.save({...config, baseUrl: ' '}), /云端地址/);
    assert.throws(() => settings.import({text: 'username=test\npassword=test'}), /云端地址/);
    settings.save(config);
    const text = JSON.stringify(settings.export());
    settings.clear();
    settings.import({text});
    assert.deepEqual(settings.export(), config);
    assert.throws(() => settings.import({text: JSON.stringify({...config, serverIp: 'invalid'})}), /IPv4/);
    assert.deepEqual(settings.export(), config);
    const opts = radarHttpsOptions(config.baseUrl, settings.read().serverIp);
    assert.equal(opts.rejectUnauthorized, true);
    opts.lookup('example.org', {}, (err, ip) => assert.equal(ip, config.serverIp));
    assert.throws(() => settings.save({...config, serverIp: 'invalid'}), /IPv4/);
    assert.throws(() => settings.save({...config, baseUrl: 'http:\/\/example.org'}), /HTTPS/);
    const challenge = new Response('challenge', {status: 403, headers: {'cf-mitigated':'challenge','cf-ray':'1234-PDX'}});
    await assert.rejects(readRadarResponse(challenge, 'github'), /Cloudflare.*1234-PDX/);
    for (const status of [401, 403]) {
      const response = new Response('denied', { status });
      await assert.rejects(readRadarResponse(response, 'github'), /HTTP/);
      assert.equal(response.bodyUsed, true);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
