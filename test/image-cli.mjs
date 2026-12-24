import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { command, loginEnv } from '../vendor/image-cli/image_cli.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'fox-image-cli-'));
try {
  const user = path.join(root, 'user'), account = path.join(root, 'account');
  const session = { HOME: account, CODEX_HOME: path.join(account, '.codex'), HTTPS_PROXY: 'http://127.0.0.1:1' };
  const token = home => path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  for (const home of [user, account]) {
    await mkdir(path.join(home, '.codex'), { recursive: true });
    await mkdir(path.dirname(token(home)), { recursive: true });
  }
  assert.equal(loginEnv('codex', session, user), session, 'without any login the CLI reports it itself');
  await writeFile(path.join(user, '.codex', 'auth.json'), '{}');
  await writeFile(token(user), '');
  assert.deepEqual(loginEnv('codex', session, user), { ...session, CODEX_HOME: path.join(user, '.codex') }, 'the proxy is kept');
  assert.equal(loginEnv('agy', session, user).HOME, user);
  const keyed = { ...session, CODEX_API_KEY: 'x' };
  assert.equal(loginEnv('codex', keyed, user), keyed);
  await writeFile(path.join(account, '.codex', 'auth.json'), '{}');
  await writeFile(token(account), '');
  assert.equal(loginEnv('codex', session, user), session, "the account's own login comes first");
  assert.equal(loginEnv('agy', session, user), session);
  assert.equal(command('codex', '-x', '/out').at(-2), '--', 'a prompt is never read as an option');
  console.log('PASS: image CLI picks a usable login and keeps the session proxy');
} finally { await rm(root, { recursive: true, force: true }); }
