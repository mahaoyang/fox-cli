const assert = require('node:assert/strict');
const { checkUpdate, newer, downloadInstaller, cleanupInstallers } = require('../server/infrastructure/system/app-update.cjs');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
(async () => {
  assert(newer('v0.10.0', '0.2.0'));
  assert(!newer('v0.2.0', '0.2.0'));
  assert(!newer('v0.1.9', '0.2.0'));
  assert(!newer('v1.0.0-beta', '0.2.0'));
  const data = Buffer.from('test installer');
  const digest = createHash('sha256').update(data).digest('hex');
  const asset = { state: 'uploaded', name: 'Fox CLI Setup 0.3.0.exe', browser_download_url: 'https://github.com/mahaoyang/fox-cli/releases/download/v0.3.0/setup.exe', digest: 'sha256:' + digest, size: data.length };
  const mock = async () => ({ ok: true, json: async () => ({ tag_name: 'v0.3.0', assets: [asset] }) });
  const release = await checkUpdate('0.2.0', mock);
  assert(release.available); assert.equal(release.installer.digest, digest);
  asset.browser_download_url = 'https://malicious.example/setup.exe';
  assert.equal((await checkUpdate('0.2.0', mock)).installer, null);
  asset.browser_download_url = 'https://github.com/mahaoyang/fox-cli/releases/download/v0.3.0/setup.exe';
  delete asset.digest;
  assert.equal((await checkUpdate('0.2.0', mock)).installer, null);
  assert.equal((await checkUpdate('0.2.0', async () => ({ status: 404 }))).published, false);
  await assert.rejects(checkUpdate('0.2.0', async () => ({ status: 403 })), /403/);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-update-test-'));
  try {
    const request = async () => new Response(data);
    const file = await downloadInstaller(release.installer, directory, request);
    assert.deepEqual(await fs.readFile(file), data);
    await assert.rejects(downloadInstaller({ ...release.installer, digest: '0'.repeat(64) }, directory, request), /校验失败/);
    await assert.rejects(downloadInstaller({ ...release.installer, size: 1 }, directory, request), /校验失败/);
    assert.equal((await fs.readdir(directory)).length, 1);
    assert.equal(await cleanupInstallers(directory), 1);
    assert.equal((await fs.readdir(directory)).length, 0);
    assert.equal(await cleanupInstallers(path.join(directory, 'missing')), 0);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
  console.log('app-update: passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
