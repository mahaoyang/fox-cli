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
    const distros = [];
    for (const name of names) {
      try {
        const probe = await run(executable, ['--distribution',name,'--exec','sh','-c','uname -m'], {windowsHide:true,timeout:15000,encoding:'buffer'});
        if (decode(probe.stdout) === 'x86_64') distros.push(name);
      } catch {}
    }
    // --list --quiet lists the default first. Probe explicitly rather than parsing localized status text.
    try {
      const probe = await run(executable, ['--exec','sh','-c','printf "%s" "$WSL_DISTRO_NAME"'], {windowsHide:true,timeout:10000,encoding:'buffer'});
      const preferred = decode(probe.stdout), index = distros.indexOf(preferred);
      if (index > 0) distros.unshift(...distros.splice(index,1));
    } catch {}
    return { executable, distros };
  } catch { return { executable, distros: [] }; }
}
function chooseRuntime(saved, distros) {
  const requested = saved?.mode || (distros.length ? 'wsl' : 'native');
  const distro = distros.includes(saved?.distro) ? saved.distro : distros[0] || null;
  return { mode: requested === 'wsl' && distro ? 'wsl' : 'native', distro, notice: requested === 'wsl' && !distro ? '未找到可用 WSL，当前使用 Windows 原生模式。' : '' };
}
async function wslLaunch(root, runtime, executable, run = execute) {
  const args = ['--distribution',runtime.distro,'--exec'];
  const result = await run(executable, [...args,'wslpath','-u',root], {windowsHide:true,timeout:15000,encoding:'buffer'});
  const linux = decode(result.stdout);
  const layouts = [linux, `${linux}/backend`];
  let selected;
  const failures = [];
  for (const directory of layouts) {
    const binary = `${directory}/node-linux`;
    try {
      await run(executable, [...args,binary,'--version'], {windowsHide:true,timeout:15000,encoding:'buffer'});
      selected = { binary, server: `${directory}/server.mjs` };
      break;
    } catch (error) { failures.push(error.message); }
  }
  if (!selected) throw new Error(`未找到安装包内可运行的 WSL 后端 Node：${failures.join('；')}`);
  return { command: executable, args: [...args,'sh','-c',`export HOST=127.0.0.1 PORT=41877 FOX_DESKTOP=1; exec ${quote(selected.binary)} ${quote(selected.server)}`] };
}
module.exports = { decode, discoverWsl, chooseRuntime, wslLaunch };
