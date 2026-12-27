#!/usr/bin/env node
// Runs another CLI's built-in image tool. A Fox session keeps each account in its own directory, so a CLI that
// this account never signed in to falls back to the login of the machine's user. Proxy variables stay untouched.
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runImageCli } from './output.mjs';

function hasAgyLogin(home) {
  const token = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  const stat = statSync(token, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0;
}

export function loginEnv(cli, env = process.env, userHome = os.userInfo().homedir) {
  const home = env.HOME || env.USERPROFILE || userHome;
  if (cli === 'codex') {
    const own = env.CODEX_HOME || path.join(home, '.codex'), native = path.join(userHome, '.codex');
    if (env.CODEX_API_KEY || existsSync(path.join(own, 'auth.json')) || !existsSync(path.join(native, 'auth.json'))) return env;
    return { ...env, CODEX_HOME: native };
  }
  if (hasAgyLogin(home)) return env;
  if (!hasAgyLogin(userHome)) throw new Error('未找到 agy 登录凭据，已跳过交互登录');
  return { ...env, HOME: userHome, USERPROFILE: userHome };
}

export function command(cli, prompt, directory, images = [], file) {
  if (file) prompt += `\n用内置生图工具生成一张图片，将最终成图以 PNG 格式保存到：${file}`;
  return cli === 'codex'
    ? ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-C', directory,
      ...images.flatMap(file => ['-i', file]), '--', prompt]
    : [...(file ? ['--no-server'] : []), '-p', prompt];
}

async function main([cli, prompt, ...args]) {
  const output = args[0] && !args[0].startsWith('-') ? args.shift() : '.';
  let options;
  try {
    options = parseArgs({ args, options: {
      out: { type: 'string' }, timeout: { type: 'string' }, i: { type: 'string', multiple: true },
    } }).values;
  } catch { /* Report the same usage for invalid options and invalid combinations. */ }
  const timeout = Number(options?.timeout ?? 420);
  if (!['agy', 'codex'].includes(cli) || !prompt || !options || (options.i && cli !== 'codex')
      || (options.out !== undefined && !/\.png$/i.test(options.out)) || (options.timeout && !options.out)
      || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483) {
    console.error('用法：node image_cli.mjs <agy|codex> <提示词> [输出目录] [--out 文件.png [--timeout 秒]] [-i 参考图]…（仅 Codex 支持 -i）');
    process.exitCode = 2;
    return;
  }
  const images = (options.i ?? []).map(file => path.resolve(file));
  const target = options.out && path.resolve(output, options.out);
  process.exitCode = await runImageCli({
    cli, env: loginEnv(cli), target, timeout,
    directory: target ? path.dirname(target) : path.resolve(output),
    makeArgs: (cwd, file) => command(cli, prompt, cwd, images, file),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
