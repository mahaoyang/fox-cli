param([string]$TestDistro)

$ErrorActionPreference = 'Stop'
$logDirectory = Join-Path $env:LOCALAPPDATA 'Fox CLI\logs'
$logPath = Join-Path $logDirectory 'installer-wsl-dependencies.log'
$systemDirectory = if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
    Join-Path $env:SystemRoot 'Sysnative'
} else {
    Join-Path $env:SystemRoot 'System32'
}
$wsl = Join-Path $systemDirectory 'wsl.exe'

function Write-InstallLog([string]$Message) {
    $line = "{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fffK'), $Message
    try {
        [IO.File]::AppendAllText($logPath, $line + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
    } catch {
        Write-Output $line
    }
}

try {
    New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
    Write-InstallLog 'START quiet WSL dependency setup.'
    if (!(Test-Path $wsl)) {
        $fallbackWsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
        if (Test-Path $fallbackWsl) { $wsl = $fallbackWsl }
    }
    if (!(Test-Path $wsl)) {
        Write-InstallLog 'SKIP wsl.exe not found.'
        exit 2
    }

    $rawNames = @(& $wsl --list --quiet 2>&1)
    $listExitCode = $LASTEXITCODE
    $names = @($rawNames | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ -and $_ -notmatch '^(docker-desktop|rancher-desktop)(-|$)' })
    Write-InstallLog "WSL list exit code: $listExitCode; distributions: $($names -join ', ')"
    if ($listExitCode -ne 0 -or !$names.Count) {
        Write-InstallLog 'SKIP no usable WSL distribution.'
        exit 2
    }

    $distro = $TestDistro
    if ($distro -and $names -notcontains $distro) { throw "Test distribution '$distro' is not registered." }
    if (!$distro) {
        $verbose = @(& $wsl --list --verbose 2>&1 | ForEach-Object { ($_ -replace "`0", '').Trim() })
        $defaultLine = $verbose | Where-Object { $_ -match '^\*\s+' } | Select-Object -First 1
        if ($defaultLine -match '^\*\s+(\S+)') { $distro = $matches[1] }
        if (!$distro -or $names -notcontains $distro) { $distro = $names[0] }
    }
    Write-InstallLog "Selected default distribution: $distro"

    $command = 'set -eu; if command -v bwrap >/dev/null 2>&1; then echo bubblewrap_already_installed; exit 0; fi; if ! command -v apt-get >/dev/null 2>&1; then echo apt_not_supported; exit 1; fi; export DEBIAN_FRONTEND=noninteractive; apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 update && apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 install -y bubblewrap'
    Write-InstallLog 'Running non-interactive apt installation as WSL root.'
    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $installOutput = @(& $wsl --distribution $distro --user root --exec sh -c $command 2>&1)
        $installExitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }
    foreach ($line in $installOutput) { Write-InstallLog "WSL: $line" }
    Write-InstallLog "WSL dependency command exit code: $installExitCode"
    if ($installExitCode -ne 0) { exit 1 }

    Write-InstallLog 'SUCCESS bubblewrap is installed or was already present.'
    exit 0
} catch {
    Write-InstallLog "EXCEPTION $($_.Exception.ToString())"
    exit 1
}
