$ErrorActionPreference = 'Stop'
function Write-UpdateLog($message) {
    try { Add-Content -LiteralPath $env:FOX_UPDATE_LOG -Value "$(Get-Date -Format o) $message" } catch {}
}
Write-UpdateLog "Installer handoff started"
$installed = $false
try {
    $parent = Get-Process -Id ([int]$env:FOX_UPDATE_PARENT) -ErrorAction SilentlyContinue
    if ($parent -and !$parent.HasExited) {
        try { Wait-Process -InputObject $parent -Timeout 30 }
        catch { if (!$parent.HasExited) { throw } }
    }
    Write-UpdateLog "Starting installer"
    # Without /S the one-click installer shows its progress window and reopens the app itself.
    $installer = Start-Process -FilePath $env:FOX_UPDATE_INSTALLER -ArgumentList '--updated' -PassThru
    # Start-Process -Wait would also wait for the reopened app; wait for the installer only.
    $null = $installer.Handle
    $installer.WaitForExit()
    Write-UpdateLog "Installer exit code: $($installer.ExitCode)"
    if ($installer.ExitCode -ne 0) { throw "安装器退出码 $($installer.ExitCode)" }
    $installed = $true
} catch {
    Write-UpdateLog $_.Exception.Message
    try { [IO.File]::WriteAllText($env:FOX_UPDATE_RESULT, $_.Exception.Message) } catch {}
} finally {
    try { Remove-Item -LiteralPath $env:FOX_UPDATE_WORKER -Force } catch {}
    if (!$parent -or $parent.HasExited) {
        if ($installed) {
            try { Remove-Item -LiteralPath $env:FOX_UPDATE_INSTALLER -Force } catch {}
            try { [IO.Directory]::Delete((Split-Path -LiteralPath $env:FOX_UPDATE_INSTALLER)) } catch {}
        }
        if (!$installed -and (Test-Path -LiteralPath $env:FOX_UPDATE_APP -PathType Leaf)) {
            try { Start-Process -FilePath $env:FOX_UPDATE_APP } catch { Write-UpdateLog $_.Exception.Message }
        }
    }
}
