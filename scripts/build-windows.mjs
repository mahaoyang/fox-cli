import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('请使用 Windows x64 Node.js 构建 Windows 安装包');
}
// fnm can launch node.exe without adding its npm.cmd directory to PATH.
process.env.PATH = `${path.win32.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ''}`;

const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');
const winRoot = path.win32.parse(process.cwd()).root;
let wslProject;
if (/^[a-z]:\\$/i.test(winRoot)) {
  const drive = winRoot[0].toLowerCase();
  wslProject = `/mnt/${drive}/${process.cwd().slice(winRoot.length).replaceAll('\\', '/')}`;
} else if (/^\\\\wsl(?:\.localhost|\$)\\/i.test(winRoot)) {
  // When called from WSL through Windows fnm's node.exe, the project cwd is a
  // WSL UNC path. Ask the active WSL distro for its native Linux path.
  wslProject = execFileSync('wsl.exe', ['--exec', 'wslpath', '-u', process.cwd()], {encoding:'utf8'}).trim();
} else {
  throw new Error('项目路径必须是 Windows 盘符路径或 WSL UNC 路径');
}
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

// The app runs its backend inside WSL, so prepare its Linux Node runtime and
// Windows icon in WSL, then let native Windows Node build the Electron installer.
const prepareInWsl = `cd ${quote(wslProject)} && linux_node="$HOME/.local/share/fnm/aliases/default/bin/node"; if [ ! -x "$linux_node" ]; then linux_node="$(command -v node)" || exit 1; fi; bash scripts/check-channel-wheel.sh "$linux_node" && "$linux_node" scripts/prepare-desktop.mjs && "$linux_node" scripts/prepare-windows-icon.mjs`;
execFileSync('wsl.exe', ['--exec', 'bash', '-lc', prepareInWsl], {stdio:'inherit', timeout:300000});
const windowsIcon = path.resolve('build/fox-win.ico');
const version = require('electron/package.json').version;
const manifestCache = path.resolve(`.desktop/SHASUMS256-${version}.txt`);
let manifest = await fs.readFile(manifestCache, 'utf8').catch(() => '');
if (!manifest) {
  manifest = execFileSync('curl.exe', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '15', '--max-time', '90', `https://github.com/electron/electron/releases/download/v${version}/SHASUMS256.txt`], {encoding:'utf8', timeout:300000});
  await fs.mkdir(path.dirname(manifestCache), {recursive:true});
  await fs.writeFile(manifestCache, manifest);
  for (const entry of await fs.readdir(path.dirname(manifestCache)).catch(() => [])) {
    if (entry.startsWith('SHASUMS256-') && entry !== path.basename(manifestCache)) {
      await fs.rm(path.join(path.dirname(manifestCache), entry), { force: true });
    }
  }
}
const checksums = Object.fromEntries(manifest.trim().split(/\r?\n/).map(line => {
  const match = line.match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
  if (!match) throw new Error('Electron 官方校验清单格式错误');
  return [match[2], match[1]];
}));
if (!checksums[`electron-v${version}-win32-x64.zip`]) throw new Error('官方清单缺少 Windows x64 校验值');

const compressionThreads = Math.min(availableParallelism(), 16);
// Compress the bundled Electron and WSL Node binaries without changing offline startup.
process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= '3';
const finalOutputDir = path.resolve('release/windows');
const useLocalNtfsBuild = /^\\\\wsl(?:\.localhost|\$)\\/i.test(winRoot);
const buildOutputDir = useLocalNtfsBuild
  ? await fs.mkdtemp(path.join(tmpdir(), 'fox-cli-win-build-'))
  : finalOutputDir;
// electron-builder has no 7-Zip thread option. Scope the override to its NSIS payload.
const builderUtil = require('builder-util');
const builderExec = builderUtil.exec;
builderUtil.exec = function (file, args, ...options) {
  if (/^7za\.exe$/i.test(path.basename(file)) && args?.[0] === 'a'
    && args.some(arg => arg.endsWith('.nsis.7z')) && args.includes('-mf=BCJ')) {
    console.log(`Windows 安装包压缩级别 ${process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL}，最多 ${compressionThreads} 个线程`);
    args = [...args, `-mmt=${compressionThreads}`];
  }
  return builderExec.call(this, file, args, ...options);
};
// The installer's single progress bar needs 7-Zip to report back, which the template's
// unpack macro cannot be configured to do. Patch it for this build only.
const extractTemplate = path.join(path.dirname(require.resolve('app-builder-lib/package.json')), 'templates/nsis/include/extractAppPackage.nsh');
const originalExtract = await fs.readFile(extractTemplate, 'utf8');
const extractCall = 'Nsis7z::Extract "${FILE}"';
if (originalExtract.split(extractCall).length !== 3) throw new Error('electron-builder 解压模板已变化，请更新进度条补丁');
try {
  try {
    await fs.writeFile(extractTemplate, originalExtract.replaceAll(extractCall, '!insertmacro foxExtract "${FILE}"'));
    await build({
      targets:Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
      config:{
        directories:{output:buildOutputDir},
        electronDownload:{checksums},
        win:{icon:windowsIcon},
        nsis:{installerIcon:windowsIcon, uninstallerIcon:windowsIcon, installerHeaderIcon:windowsIcon}
      }
    });
  } finally {
    builderUtil.exec = builderExec;
    await fs.writeFile(extractTemplate, originalExtract);
  }
  process.env.FOX_WIN_BUILD_DIR = buildOutputDir;
  await import('./verify-desktop.mjs');
  {
    const pkgVersion = require('../package.json').version;
    const installerName = `Fox CLI Setup ${pkgVersion}.exe`;
    await fs.mkdir(finalOutputDir, { recursive: true });
    const installer = path.join(finalOutputDir, installerName);
    if (useLocalNtfsBuild) await fs.copyFile(path.join(buildOutputDir, installerName), installer);
    if (!(await fs.stat(installer)).size) throw new Error('Windows 安装包为空');
    for (const file of await fs.readdir(finalOutputDir, { withFileTypes: true })) {
      if (file.isFile() && file.name !== installerName && /^Fox CLI Setup \d+\.\d+\.\d+\.exe$/.test(file.name)) {
        await fs.unlink(path.join(finalOutputDir, file.name));
      }
    }
  }
} finally {
  if (useLocalNtfsBuild) {
    await fs.rm(buildOutputDir, { recursive: true, force: true }).catch(() => {});
  }
}
