#!/usr/bin/env node
// Runs another CLI's built-in image tool. A Fox session keeps each account in its own directory, so a CLI that
// this account never signed in to falls back to the login of the machine's user. Proxy variables stay untouched.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const agyToken = home => path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

export function loginEnv(cli, env = process.env, userHome = os.userInfo().homedir) {
  const home = env.HOME || env.USERPROFILE || userHome;
  if (cli === 'codex') {
    const own = env.CODEX_HOME || path.join(home, '.codex'), native = path.join(userHome, '.codex');
    if (env.CODEX_API_KEY || existsSync(path.join(own, 'auth.json')) || !existsSync(path.join(native, 'auth.json'))) return env;
    return { ...env, CODEX_HOME: native };
  }
  if (existsSync(agyToken(home)) || !existsSync(agyToken(userHome))) return env;
  return { ...env, HOME: userHome, USERPROFILE: userHome };
}

export function command(cli, prompt, directory) {
  return cli === 'codex'
    ? ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-C', directory, '--', prompt]
    : ['-p', prompt];
}

function main([cli, prompt, output = '.']) {
  if (!['agy', 'codex'].includes(cli) || !prompt) {
    console.error('用法：node image_cli.mjs <agy|codex> <提示词> [输出目录]');
    process.exitCode = 2;
    return;
  }
  const directory = path.resolve(output);
  mkdirSync(directory, { recursive: true });
  // codex exec would wait for more input on an open stdin.
  const child = spawn(cli, command(cli, prompt, directory), { cwd: directory, env: loginEnv(cli), stdio: ['ignore', 'inherit', 'inherit'] });
  child.on('error', error => { console.error(`${cli} 无法启动：${error.message}`); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
