$ErrorActionPreference = 'Stop'
function Write-UpdateLog($message) {
    try { Add-Content -LiteralPath $env:FOX_UPDATE_LOG -Value "$(Get-Date -Format o) $message" } catch {}
}
try {
    $parent = Get-Process -Id ([int]$env:FOX_UPDATE_PARENT) -ErrorAction SilentlyContinue
    if ($parent -and !$parent.HasExited) {
        try { Wait-Process -InputObject $parent -Timeout 30 }
        catch { if (!$parent.HasExited) { throw } }
    }
    $installer = Start-Process -FilePath $env:FOX_UPDATE_INSTALLER -ArgumentList '/S', '--updated' -Wait -PassThru
    Write-UpdateLog "Installer exit code: $($installer.ExitCode)"
} catch {
    Write-UpdateLog $_.Exception.Message
} finally {
    if (!$parent -or $parent.HasExited) {
        if (Test-Path -LiteralPath $env:FOX_UPDATE_APP -PathType Leaf) {
            try { Start-Process -FilePath $env:FOX_UPDATE_APP } catch { Write-UpdateLog $_.Exception.Message }
        }
        try { Remove-Item -LiteralPath $env:FOX_UPDATE_INSTALLER -Force } catch {}
        try { [IO.Directory]::Delete((Split-Path -LiteralPath $env:FOX_UPDATE_INSTALLER)) } catch {}
    }
}
