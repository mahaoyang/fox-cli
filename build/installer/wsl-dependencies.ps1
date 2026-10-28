param([string]$TestDistro)

$ErrorActionPreference = 'Stop'

$logDirectory = Join-Path $env:LOCALAPPDATA 'Fox CLI\logs'
$logPath = Join-Path $logDirectory 'installer-wsl-dependencies.log'
$systemDirectory = if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
    # A 32-bit installer helper sees System32 redirected to SysWOW64. Sysnative
    # is the documented escape hatch to reach the native 64-bit WSL executable.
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
        # Installation output still goes to the NSIS details log if the user
        # profile is not writable. Do not mask the original installation result.
        Write-Output $line
    }
}

function New-FoxDialog([string]$Title, [int]$Width, [int]$Height) {
    $form = New-Object Windows.Forms.Form
    $form.Text = $Title
    $form.ClientSize = New-Object Drawing.Size($Width,$Height)
    $form.AutoScaleMode = [Windows.Forms.AutoScaleMode]::Dpi
    $form.Font = New-Object Drawing.Font('Microsoft YaHei UI',9)
    $form.BackColor = [Drawing.ColorTranslator]::FromHtml('#171911')
    $form.ForeColor = [Drawing.ColorTranslator]::FromHtml('#EEE9D8')
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'None'
    $form.ShowInTaskbar = $false
    $form.TopMost = $true
    $form.Add_Paint({
        param($sender, $eventArgs)
        $pen = New-Object Drawing.Pen([Drawing.ColorTranslator]::FromHtml('#484B3D'))
        $eventArgs.Graphics.DrawRectangle($pen,0,0,$sender.ClientSize.Width - 1,$sender.ClientSize.Height - 1)
        $pen.Dispose()
    })

    $bar = New-Object Windows.Forms.Panel
    $bar.BackColor = [Drawing.ColorTranslator]::FromHtml('#202219')
    $bar.SetBounds(1,1,$Width - 2,44)
    $bar.Anchor = 'Top,Left,Right'
    # Keep the custom title bar draggable without Add-Type/PInvoke. Add-Type
    # can fail when Windows removes its temporary compiler source file, which
    # used to abort dependency installation before WSL was contacted.
    $formRef = $form
    $drag = [pscustomobject]@{ Active = $false; Cursor = [Drawing.Point]::Empty; Form = [Drawing.Point]::Empty }
    $beginDrag = {
        param($sender, $eventArgs)
        if ($eventArgs.Button -eq [Windows.Forms.MouseButtons]::Left) {
            $drag.Active = $true
            $drag.Cursor = [Windows.Forms.Cursor]::Position
            $drag.Form = $formRef.Location
        }
    }.GetNewClosure()
    $moveDrag = {
        param($sender, $eventArgs)
        if ($drag.Active -and [Windows.Forms.Control]::MouseButtons -eq [Windows.Forms.MouseButtons]::Left) {
            $cursor = [Windows.Forms.Cursor]::Position
            $formRef.Location = New-Object Drawing.Point(($drag.Form.X + $cursor.X - $drag.Cursor.X), ($drag.Form.Y + $cursor.Y - $drag.Cursor.Y))
        }
    }.GetNewClosure()
    $endDrag = { $drag.Active = $false }.GetNewClosure()
    $bar.Add_MouseDown($beginDrag)
    $bar.Add_MouseMove($moveDrag)
    $bar.Add_MouseUp($endDrag)

    $caption = New-Object Windows.Forms.Label
    $caption.Text = $Title
    $caption.Font = New-Object Drawing.Font('Microsoft YaHei UI',10,[Drawing.FontStyle]::Regular)
    $caption.ForeColor = [Drawing.ColorTranslator]::FromHtml('#EEE9D8')
    $caption.SetBounds(18,11,$Width - 80,24)
    $caption.Add_MouseDown($beginDrag)
    $caption.Add_MouseMove($moveDrag)
    $caption.Add_MouseUp($endDrag)

    $close = New-Object Windows.Forms.Button
    $close.SetBounds($Width - 45,1,44,43)
    $close.Anchor = 'Top,Right'
    $close.FlatStyle = [Windows.Forms.FlatStyle]::Flat
    $close.FlatAppearance.BorderSize = 0
    $close.FlatAppearance.MouseOverBackColor = [Drawing.ColorTranslator]::FromHtml('#713E36')
    $close.BackColor = [Drawing.ColorTranslator]::FromHtml('#202219')
    $close.ForeColor = [Drawing.ColorTranslator]::FromHtml('#C8C2AD')
    $close.Font = New-Object Drawing.Font('Segoe UI Symbol',12)
    $close.Text = '×'
    $close.TabStop = $false
    $close.Add_Click({ $formRef.Close() }.GetNewClosure())
    $bar.Controls.AddRange(@($caption,$close))
    $form.Controls.Add($bar)
    return $form
}

function Show-Info([string]$Message, [string]$Title = 'Fox CLI · 运行环境') {
    $form = New-FoxDialog $Title 500 190
    $messageLabel = New-Object Windows.Forms.Label
    $messageLabel.Text = $Message
    $messageLabel.ForeColor = [Drawing.ColorTranslator]::FromHtml('#D5D0BE')
    $messageLabel.SetBounds(22,66,456,62)
    $ok = New-Object Windows.Forms.Button
    $ok.Text = '确定'
    $ok.SetBounds(382,132,96,36)
    $ok.FlatStyle = [Windows.Forms.FlatStyle]::Flat
    $ok.FlatAppearance.BorderColor = [Drawing.ColorTranslator]::FromHtml('#BDC891')
    $ok.BackColor = [Drawing.ColorTranslator]::FromHtml('#BDC891')
    $ok.ForeColor = [Drawing.ColorTranslator]::FromHtml('#25281D')
    $ok.UseVisualStyleBackColor = $false
    $formRef = $form
    $ok.Add_Click({ $formRef.Close() }.GetNewClosure())
    $form.Controls.AddRange(@($messageLabel,$ok))
    $form.AcceptButton = $ok
    [void]$form.ShowDialog()
    $form.Dispose()
}

try {
    New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
    Add-Type -AssemblyName System.Windows.Forms
    [Windows.Forms.Application]::EnableVisualStyles()
    Write-InstallLog 'START WSL dependency helper launched.'
    Write-InstallLog "Windows user: $env:USERDOMAIN\$env:USERNAME"
    Write-InstallLog "Log path: $logPath"

    if (!(Test-Path $wsl) -and $systemDirectory -ne (Join-Path $env:SystemRoot 'System32')) {
        $fallbackWsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
        if (Test-Path $fallbackWsl) { $wsl = $fallbackWsl }
    }
    if (!(Test-Path $wsl)) {
        Write-InstallLog "SKIP wsl.exe not found. Checked $wsl and native System32."
        Show-Info "未检测到 WSL，已跳过依赖安装。`n日志：$logPath"
        exit 2
    }

    Write-InstallLog 'Enumerating WSL distributions.'
    $rawNames = @(& $wsl --list --quiet 2>&1)
    $listExitCode = $LASTEXITCODE
    $names = @($rawNames | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ -and $_ -notmatch '^(docker-desktop|rancher-desktop)(-|$)' })
    Write-InstallLog "WSL list exit code: $listExitCode; distributions: $($names -join ', ')"
    if ($listExitCode -ne 0 -or !$names.Count) {
        Write-InstallLog "SKIP no usable WSL distributions (exit code $listExitCode). Output: $($rawNames -join ' | ')"
        Show-Info "未检测到可用的 WSL 发行版，已跳过依赖安装。`n日志：$logPath"
        exit 2
    }

    if ($TestDistro) {
        if ($names -notcontains $TestDistro) { throw "Test distribution '$TestDistro' is not registered." }
        $distro = $TestDistro
        Write-InstallLog "TEST MODE selected distribution: $distro"
    } else {
    $muted = [Drawing.ColorTranslator]::FromHtml('#AAA58F')
    $accent = [Drawing.ColorTranslator]::FromHtml('#BDC891')
    $border = [Drawing.ColorTranslator]::FromHtml('#484B3D')
    $form = New-FoxDialog 'Fox CLI · 运行环境' 520 330
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    # nsExec starts PowerShell hidden. Keep this separate authorization window
    # above the installer so it cannot look like the checked option did nothing.
    $form.TopMost = $true
    $title = New-Object Windows.Forms.Label
    $title.Text = '准备 WSL 运行环境'
    $title.Font = New-Object Drawing.Font('Microsoft YaHei UI',13,[Drawing.FontStyle]::Bold)
    $title.SetBounds(24,62,472,30)
    $description = New-Object Windows.Forms.Label
    $description.Text = '安装 bubblewrap，为 Codex 补齐系统沙箱组件。'
    $description.ForeColor = $muted
    $description.SetBounds(24,98,472,24)
    $label = New-Object Windows.Forms.Label
    $label.Text = 'WSL 发行版'
    $label.SetBounds(24,136,472,22)
    $select = New-Object Windows.Forms.ComboBox
    $select.DropDownStyle = 'DropDownList'
    $select.SetBounds(24,162,472,32)
    $select.BackColor = [Drawing.ColorTranslator]::FromHtml('#24271E')
    $select.ForeColor = [Drawing.ColorTranslator]::FromHtml('#EEE9D8')
    foreach ($name in $names) { [void]$select.Items.Add($name) }
    $select.SelectedIndex = 0
    $note = New-Object Windows.Forms.Label
    $note.Text = '点击“开始安装”后会在所选发行版中安装；此步骤不会弹出 Windows UAC。'
    $note.ForeColor = $muted
    $note.SetBounds(24,207,472,36)
    $divider = New-Object Windows.Forms.Panel
    $divider.BackColor = $border
    $divider.SetBounds(24,254,472,1)
    $ok = New-Object Windows.Forms.Button
    $ok.Text = '开始安装'
    $ok.SetBounds(384,274,112,36)
    $ok.FlatStyle = [Windows.Forms.FlatStyle]::Flat
    $ok.FlatAppearance.BorderColor = $accent
    $ok.BackColor = $accent
    $ok.ForeColor = [Drawing.ColorTranslator]::FromHtml('#25281D')
    $ok.UseVisualStyleBackColor = $false
    $ok.DialogResult = [Windows.Forms.DialogResult]::OK
    $cancel = New-Object Windows.Forms.Button
    $cancel.Text = '跳过'
    $cancel.SetBounds(282,274,92,36)
    $cancel.FlatStyle = [Windows.Forms.FlatStyle]::Flat
    $cancel.FlatAppearance.BorderColor = $border
    $cancel.BackColor = [Drawing.ColorTranslator]::FromHtml('#202219')
    $cancel.ForeColor = [Drawing.ColorTranslator]::FromHtml('#D5D0BE')
    $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel
    $form.Controls.AddRange(@($title,$description,$label,$select,$note,$divider,$ok,$cancel))
    $form.AcceptButton = $ok
    $form.CancelButton = $cancel
    $form.Add_Shown({ $form.Activate(); $form.TopMost = $true })
    Write-InstallLog 'Showing the WSL distribution selection dialog.'
    $dialogResult = $form.ShowDialog()
    $distro = [string]$select.SelectedItem
    $form.Dispose()
    if ($dialogResult -ne [Windows.Forms.DialogResult]::OK) {
        Write-InstallLog 'SKIP user selected Skip or closed the distribution dialog.'
        exit 2
    }

    }
    Write-InstallLog "Selected distribution: $distro"
    # This installs inside the user's own WSL distribution as Linux root. It
    # does not elevate the Windows installer and must not trigger Windows UAC.
    $command = 'set -eu; if command -v bwrap >/dev/null 2>&1; then echo bubblewrap_already_installed; exit 0; fi; if ! command -v apt-get >/dev/null 2>&1; then echo apt_not_supported; exit 1; fi; export DEBIAN_FRONTEND=noninteractive; apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 update && apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 install -y bubblewrap'
    Write-InstallLog 'Running WSL command as the distribution root user: apt-get update && apt-get install -y bubblewrap'
    Write-InstallLog "Shell command: $command"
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
    if ($installExitCode -ne 0) {
        Write-InstallLog 'FAIL dependency installation did not complete.'
        exit 1
    }

    Write-InstallLog 'SUCCESS bubblewrap is installed or was already present.'
    Show-Info "WSL 运行依赖已就绪。`n日志：$logPath"
    exit 0
} catch {
    Write-InstallLog "EXCEPTION $($_.Exception.ToString())"
    exit 1
}
