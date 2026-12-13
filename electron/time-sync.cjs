const { execFile } = require('node:child_process');
const path = require('node:path');

// Only the fixed service start and one-shot resync run elevated.
const sync = String.raw`
  $ErrorActionPreference = 'Stop'
  Start-Service -Name W32Time
  & "$env:SystemRoot\System32\w32tm.exe" /resync /rediscover
  exit $LASTEXITCODE
`;
const encoded = Buffer.from(sync, 'utf16le').toString('base64');
const launch = `
  $ErrorActionPreference = 'Stop'
  try {
    $p = Start-Process -FilePath "$PSHOME\\powershell.exe" -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${encoded}'
    exit $p.ExitCode
  } catch {
    if ($_.Exception.NativeErrorCode -eq 1223) { exit 1223 }
    exit 1
  }
`;

let pending;
function syncWindowsTime() {
  if (process.platform !== 'win32') throw new Error('仅支持 Windows');
  if (!pending) {
    const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    pending = new Promise(resolve => {
      execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', launch], { windowsHide: true, timeout: 90000 }, error => {
        if (!error) resolve('Windows 时间已同步');
        else if (error.code === 1223) resolve('已取消校时');
        else if (error.killed) resolve('校时超时，请检查系统时间');
        else resolve('校时失败，请检查管理员授权、Windows 时间服务和网络');
      });
    }).finally(() => { pending = null; });
  }
  return pending;
}

module.exports = { syncWindowsTime };
