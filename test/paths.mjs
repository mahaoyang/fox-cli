import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileStore } from '../server/infrastructure/files/profiles.mjs';
import assert from 'node:assert/strict';
import { normalizeDirectory } from '../server/infrastructure/files/paths.mjs';
assert.equal(normalizeDirectory('"C:\\Users\\ha\\project"'), '/mnt/c/Users/ha/project');
assert.equal(normalizeDirectory('/tmp/project'), '/tmp/project');
const distribution = process.env.WSL_DISTRO_NAME || 'Ubuntu';
assert.equal(normalizeDirectory(`\\\\wsl.localhost\\${distribution}\\home\\ha`), '/home/ha');
if (process.env.WSL_DISTRO_NAME) assert.throws(() => normalizeDirectory('\\\\wsl.localhost\\other-distribution\\home\\ha'));
assert.throws(() => normalizeDirectory('/tmp/a\nrm'));
assert.throws(() => normalizeDirectory('\\\\server\\share'));
console.log('PASS: shared Windows/WSL directory normalization and guards');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fox-workspace-')));
try {
  const { newWorkspace, restoreWorkspace } = createProfileStore(root, new Set());
  const cwd = newWorkspace();
  assert.equal(restoreWorkspace(cwd), true);
  assert.equal(restoreWorkspace(cwd), false);
  const external = path.join(root, 'external');
  assert.throws(() => restoreWorkspace(external), error => error.message.includes(external));
  assert.equal(fs.existsSync(external), false);
  fs.writeFileSync(external, 'keep');
  assert.throws(() => restoreWorkspace(external), /文件占用/);
  assert.equal(fs.readFileSync(external, 'utf8'), 'keep');
  const link = newWorkspace();
  fs.symlinkSync(path.join(root, 'missing'), link, 'junction');
  assert.throws(() => restoreWorkspace(link), /路径已改变/);
  assert.equal(fs.existsSync(path.join(root, 'missing')), false);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
