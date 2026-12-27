import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { command, loginEnv } from '../vendor/image-cli/image_cli.mjs';
import { createImageCliComponent } from '../server/infrastructure/components/image-cli.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'fox-image-cli-'));
try {
  const component = createImageCliComponent({ ROOT: root });
  const directory = component.describe().path;
  await mkdir(directory, { recursive: true });
  for (const name of ['SKILL.md', 'image_cli.mjs', 'output.mjs']) {
    assert.equal(component.describe().exists, false, 'do not advertise a partial installation');
    await writeFile(path.join(directory, name), name);
  }
  const tool = component.describe();
  assert.ok(tool.exists && tool.hasSkill);
  assert.equal(tool.contractPath, undefined, 'the default image tool does not enable the background launcher');
  assert.match(tool.description.slice(0, 36), /image_cli\.mjs --out/);
  await writeFile(tool.skillPath, 'updated skill');
  assert.notEqual(component.describe().contractRevision, tool.contractRevision);

  const user = path.join(root, 'user'), account = path.join(root, 'account');
  const session = { HOME: account, CODEX_HOME: path.join(account, '.codex'), HTTPS_PROXY: 'http://127.0.0.1:1' };
  const token = home => path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  for (const home of [user, account]) {
    await mkdir(path.join(home, '.codex'), { recursive: true });
    await mkdir(path.dirname(token(home)), { recursive: true });
  }
  assert.equal(loginEnv('codex', session, user), session, 'without any login the CLI reports it itself');
  await writeFile(path.join(user, '.codex', 'auth.json'), '{}');
  assert.throws(() => loginEnv('agy', session, user), /跳过交互登录/);
  await writeFile(token(user), 'fixture');
  assert.deepEqual(loginEnv('codex', session, user), { ...session, CODEX_HOME: path.join(user, '.codex') }, 'the proxy is kept');
  assert.equal(loginEnv('agy', session, user).HOME, user);
  const keyed = { ...session, CODEX_API_KEY: 'x' };
  assert.equal(loginEnv('codex', keyed, user), keyed);
  await writeFile(path.join(account, '.codex', 'auth.json'), '{}');
  await writeFile(token(account), 'fixture');
  assert.equal(loginEnv('codex', session, user), session, "the account's own login comes first");
  assert.equal(loginEnv('agy', session, user), session);
  assert.equal(command('codex', '-x', '/out').at(-2), '--', 'a prompt is never read as an option');
  console.log('PASS: image CLI picks a usable login and keeps the session proxy');

  // Leave the wrapper's stdin pipe open. Only our stand-ins can be found on PATH.
  const script = fileURLToPath(new URL('../vendor/image-cli/image_cli.mjs', import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [script, ...args], {
    cwd: root, env: { ...session, PATH: root }, timeout: 5000,
  });
  for (const cli of ['codex', 'agy']) {
    await writeFile(path.join(root, cli), `#!/bin/sh
      test -c /dev/stdin || exit 3
      if read -r line; then exit 4; fi
      printf '%s\\n' "$@"
    `, { mode: 0o700 });
    const { stdout } = await run(cli, 'draw this', 'out');
    assert.deepEqual(stdout.trimEnd().split('\n'), command(cli, 'draw this', path.join(root, 'out')));
  }
  const { stdout } = await run('codex', '-edit', 'out', '-i', 'style 1.png', '-i', 'original.png');
  assert.deepEqual(stdout.trimEnd().split('\n').slice(-6), [
    '-i', path.join(root, 'style 1.png'), '-i', path.join(root, 'original.png'), '--', '-edit',
  ]);
  await assert.rejects(run('codex', 'edit', 'out', '-i'), { code: 2 });
  await assert.rejects(run('agy', 'edit', '-i', 'ref.png'), { code: 2 });
  console.log('PASS: both CLIs see EOF and Codex receives ordered reference images');

  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  for (const cli of ['agy', 'codex']) {
    await writeFile(path.join(root, cli), `#!${process.execPath}
      const fs = require('node:fs');
      const assert = require('node:assert/strict');
      const prompt = process.argv.at(-1);
      const output = process.cwd() + '/output.png';
      assert(prompt.endsWith(output));
      if (process.argv[1].endsWith('/agy')) assert.equal(process.argv[2], '--no-server');
      const image = Buffer.from('${png}', 'base64');
      const scenario = prompt.split('\\n')[0];
      if (scenario === 'missing') process.exit(0);
      if (scenario === 'bad') {
        image[44] ^= 1;
        fs.writeFileSync(output, image);
        process.exit(0);
      }
      if (scenario === 'fast') {
        fs.writeFileSync(output, image);
        process.exit(0);
      }
      setTimeout(() => process.exit(10), 8000);
      if (scenario === 'late') {
        process.on('SIGTERM', () => { fs.writeFileSync(output, image); process.exit(0); });
      } else if (scenario === 'cleanup') {
        fs.writeFileSync(output, image);
        process.on('SIGTERM', () => { fs.unlinkSync(output); process.exit(0); });
      } else if (scenario === 'hang') {
        process.on('SIGTERM', () => {});
        fs.writeFileSync(output, image);
      } else if (scenario === 'partial') {
        fs.writeFileSync(output, image.subarray(0, -12));
        setTimeout(() => fs.appendFileSync(output, image.subarray(-12)), 1300);
      } else {
        fs.writeFileSync('other.png', image);
      }
      console.log(process.pid);
    `);
  }
  const dest = name => path.join(root, 'out', name + '.png');
  const generate = (cli, name, ...rest) => run(cli, name, '--out', dest(name), ...rest);
  await writeFile(dest('absent'), 'old');
  const results = await Promise.all([
    generate('agy', 'hang'), generate('codex', 'partial'), generate('agy', 'fast'),
    assert.rejects(generate('agy', 'absent', '--timeout', '2'), /超时/),
    assert.rejects(generate('agy', 'missing'), /未得到完整 PNG/),
    assert.rejects(generate('codex', 'bad'), /未得到完整 PNG/),
    assert.rejects(generate('agy', 'invalid', '--timeout', '0'), { code: 2 }),
    assert.rejects(generate('agy', 'late', '--timeout', '1'), /超时/),
    generate('agy', 'cleanup'),
  ]);
  for (const [i, name] of ['hang', 'partial', 'fast'].entries()) {
    assert.equal(await readFile(dest(name), 'base64'), png);
    const lines = results[i].stdout.trim().split('\n');
    assert.equal(lines.pop(), dest(name));
    if (name !== 'fast') assert.throws(() => process.kill(Number(lines[0]), 0), { code: 'ESRCH' });
  }
  assert.equal(await readFile(dest('absent'), 'utf8'), 'old');
  assert.equal(await readFile(dest('cleanup'), 'base64'), png);
  const cancelled = generate('agy', 'cancelled');
  const [pid] = await once(cancelled.child.stdout, 'data');
  cancelled.child.kill('SIGTERM');
  await assert.rejects(cancelled, /已取消生图/);
  assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' });
  assert.deepEqual((await readdir(path.join(root, 'out'))).sort(), ['absent.png', 'cleanup.png', 'fast.png', 'hang.png', 'partial.png']);
  console.log('PASS: verified PNG ends stuck CLI, partial writes finish, unrelated/stale/corrupt files never count');
} finally { await rm(root, { recursive: true, force: true }); }
