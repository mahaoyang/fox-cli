const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const execute = promisify(execFile);
const decode = value => Buffer.isBuffer(value) ? value.toString(value.includes(0) ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '').trim() : String(value).trim();
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function wslExecutable() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  return [path.join(root,'System32','wsl.exe'),path.join(root,'Sysnative','wsl.exe')].find(file => fs.existsSync(file)) || 'wsl.exe';
}
async function discoverWsl(run = execute, executable = wslExecutable()) {
  try {
    const { stdout } = await run(executable, ['--list','--quiet'], {windowsHide:true,timeout:15000,encoding:'buffer'});
    const names = decode(stdout).split(/\r?\n/).map(s => s.replace(/^\*\s*/, '').trim()).filter(s => s && !/^(docker-desktop|rancher-desktop)(-|$)/i.test(s));
    // Registration order already puts the default first; listing must not boot
    // every installed distribution just to open the application.
    const distros = names;
    return { executable, distros };
  } catch { return { executable, distros: [] }; }
}
function chooseRuntime(saved, distros) {
  const requested = saved?.mode || (distros.length ? 'wsl' : 'native');
  const distro = distros.includes(saved?.distro) ? saved.distro : distros[0] || null;
  return { mode: requested === 'wsl' && distro ? 'wsl' : 'native', distro, notice: requested === 'wsl' && !distro ? '未找到可用 WSL，当前使用 Windows 原生模式。' : '' };
}
async function wslLaunch(root, runtime, executable) {
  const args = ['--distribution',runtime.distro,'--exec','bash','-lic'];
  // Start an interactive login shell so the backend and its CLI children inherit
  // tool paths configured in the user's WSL profile (for example nvm or cargo).
  const disabled = process.env.FOX_DISABLED_COMPONENTS;
  const componentEnv = disabled === undefined ? '' : ` FOX_DISABLED_COMPONENTS=${quote(disabled)}`;
  const script = `export HOST=127.0.0.1 PORT=41877 FOX_DESKTOP=1${componentEnv}; root=$(wslpath -u ${quote(root)}) || exit 1; for directory in "$root" "$root/backend"; do if [ -f "$directory/node-linux" ] && [ -f "$directory/server.mjs" ]; then if [ ! -x "$directory/node-linux" ]; then chmod u+x "$directory/node-linux" || exit 1; fi; exec "$directory/node-linux" "$directory/server.mjs"; fi; done; echo '未找到安装包内可运行的 WSL 后端 Node' >&2; exit 1`;
  return { command: executable, args: [...args,script] };
}
module.exports = { decode, discoverWsl, chooseRuntime, wslLaunch };
