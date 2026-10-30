import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');
if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('请在 Linux x64/WSL 中构建 Windows 安装包');
process.env.USE_SYSTEM_WINE = 'true';
const probe = execFileSync('wine', ['cmd', '/c', 'echo FOX_WINE_READY'], {encoding:'utf8', timeout:60000, env:{...process.env, WINEDEBUG:'-all'}});
if (!probe.includes('FOX_WINE_READY')) throw new Error('Wine 不可用，请安装完整 Wine（含 32 位支持及 libz-mingw-w64）');
const probe32 = execFileSync('wine', ['C:\\windows\\syswow64\\cmd.exe', '/c', 'echo FOX_WINE32_READY'], {encoding:'utf8', timeout:60000, env:{...process.env, WINEDEBUG:'-all'}});
if (!probe32.includes('FOX_WINE32_READY')) throw new Error('Wine 缺少 NSIS 所需的 32 位组件');
await import('./prepare-desktop.mjs');
const {default: windowsIcon} = await import('./prepare-windows-icon.mjs');
const version = require('electron/package.json').version;
// Fetch the official checksum with a bounded timeout; the downloader otherwise
// fetches it again even for a cached Electron zip and can stall indefinitely.
const manifestCache = path.resolve(`.desktop/SHASUMS256-${version}.txt`);
let manifest = await fs.readFile(manifestCache, 'utf8').catch(() => '');
if (!manifest) {
  manifest = execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '15', '--max-time', '90', `https://github.com/electron/electron/releases/download/v${version}/SHASUMS256.txt`], {encoding:'utf8', timeout:300000});
  await fs.mkdir(path.dirname(manifestCache), {recursive:true});
  await fs.writeFile(manifestCache, manifest);
}
const checksums = Object.fromEntries(manifest.trim().split(/\r?\n/).map(line => {
  const match = line.match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
  if (!match) throw new Error('Electron 官方校验清单格式错误');
  return [match[2], match[1]];
}));
if (!checksums[`electron-v${version}-win32-x64.zip`]) throw new Error('官方清单缺少 Windows x64 校验值');
await build({
  targets:Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
  config:{
    electronDownload:{checksums},
    win:{icon:windowsIcon},
    nsis:{installerIcon:windowsIcon, uninstallerIcon:windowsIcon, installerHeaderIcon:windowsIcon}
  }
});
await import('./verify-desktop.mjs');
