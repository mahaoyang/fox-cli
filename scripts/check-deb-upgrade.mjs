// Run with: fakeroot node scripts/check-deb-upgrade.mjs path/to/package.deb
// Exercises dpkg in a temporary root; never runs the system-changing postinst.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const deb = path.resolve(process.argv[2] || 'dist/fox-cli-manager_1.0.0_amd64.deb');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'fox-deb-upgrade-'));
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' });
try {
  const fixture = path.join(temporary, 'previous');
  const root = path.join(temporary, 'root');
  await fs.mkdir(path.join(fixture, 'DEBIAN'), { recursive: true });
  run('dpkg-deb', ['--control', deb, path.join(fixture, 'DEBIAN')]);
  const control = await fs.readFile(path.join(fixture, 'DEBIAN/control'), 'utf8');
  const name = /^Package: (.+)$/m.exec(control)[1];
  await fs.writeFile(path.join(fixture, 'DEBIAN/control'), control.replace(/^Version: .+$/m, 'Version: 0.0.1'));
  // Use the real postrm, checking its upgrade guard before allowing dpkg to run it.
  const hook = await fs.readFile(path.join(fixture, 'DEBIAN/postrm'), 'utf8');
  assert.match(hook, /remove\|purge\)/);
  for (const action of ['upgrade', 'failed-upgrade', 'abort-install', 'abort-upgrade', 'disappear']) {
    run('bash', [path.join(fixture, 'DEBIAN/postrm'), action, '1.0.0']);
  }
  await fs.rm(path.join(fixture, 'DEBIAN/postinst'), { force: true });
  const app = 'opt/Fox CLI';
  await fs.mkdir(path.join(fixture, app), { recursive: true });
  await fs.writeFile(path.join(fixture, app, 'obsolete-upgrade-probe'), 'old');
  await fs.writeFile(path.join(fixture, app, 'fox-cli-manager'), 'old executable');
  const oldDeb = path.join(temporary, 'previous.deb');
  run('dpkg-deb', ['--build', fixture, oldDeb]);
  await fs.mkdir(path.join(root, 'var/lib/dpkg/updates'), { recursive: true });
  await fs.writeFile(path.join(root, 'var/lib/dpkg/status'), '');
  const configs = [
    'home/test/.fox-cli-manager/settings.json',
    'home/test/.fox-cli-manager/sessions.json',
    'home/test/.config/fox-cli-manager/theme.json',
    'home/test/.codex/config.toml',
    'home/test/.claude/settings.json',
  ];
  for (const file of configs) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), `preserve:${file}`);
  }
  const unpack = file => run('dpkg', ['--root', root, '--log', path.join(temporary, 'dpkg.log'), '--force-not-root', '--force-script-chrootless', '--unpack', file]);
  unpack(oldDeb);
  unpack(deb);
  unpack(deb); // Reinstalling the same version must also remain clean.
  await assert.rejects(fs.access(path.join(root, app, 'obsolete-upgrade-probe')), { code: 'ENOENT' });
  assert((await fs.stat(path.join(root, app, 'fox-cli-manager'))).size > 1000);
  for (const file of configs) assert.equal(await fs.readFile(path.join(root, file), 'utf8'), `preserve:${file}`);
  const manifest = await fs.readFile(path.join(root, 'var/lib/dpkg/info', `${name}.list`), 'utf8');
  assert(!manifest.includes('/home/') && !manifest.includes('/root/'));
  console.log('DEB upgrade passed: old files removed, executable replaced, same-version reinstall passed, user settings preserved, upgrade hooks safe.');
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
