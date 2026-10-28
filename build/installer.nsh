!include MUI2.nsh
!include nsDialogs.nsh
!include LogicLib.nsh

; Keep electron-builder's registered old-version uninstall flow: it removes the
; previous application before extracting the replacement (also on reinstall).
; Do not add recursive cleanup of user profiles, WSL homes or APPDATA here.
; User data preservation is explicit in package.json; upgrades use KEEP_APP_DATA.

!ifndef BUILD_UNINSTALLER
Var FoxDependenciesCheckbox
Var FoxDependenciesEnabled

!macro customPageAfterChangeDir
  Page custom FoxDependenciesPage FoxDependenciesLeave
!macroend

Function FoxDependenciesPage
  !insertmacro MUI_HEADER_TEXT "运行环境" "补齐组件，准备开始使用 Fox CLI。"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  SetCtlColors $0 "35382D" "F2EFE6"
  ${NSD_CreateLabel} 12u 12u 90% 18u "Codex 系统沙箱"
  Pop $0
  SetCtlColors $0 "35382D" "F2EFE6"
  ${NSD_CreateLabel} 12u 34u 90% 30u "安装 bubblewrap，补齐 WSL 中的沙箱依赖。"
  Pop $0
  SetCtlColors $0 "686C5B" "F2EFE6"
  ${NSD_CreateCheckbox} 12u 70u 90% 22u "安装 WSL 运行依赖（推荐）"
  Pop $FoxDependenciesCheckbox
  SetCtlColors $FoxDependenciesCheckbox "35382D" "F2EFE6"
  ${NSD_Check} $FoxDependenciesCheckbox
  ${NSD_CreateLabel} 12u 106u 90% 42u "安装过程中会打开单独的 WSL 窗口，不会触发 Windows UAC。$\r$\n需要联网 · 保留已有用户配置。"
  Pop $0
  SetCtlColors $0 "686C5B" "F2EFE6"
  nsDialogs::Show
FunctionEnd

Function FoxDependenciesLeave
  ${NSD_GetState} $FoxDependenciesCheckbox $FoxDependenciesEnabled
FunctionEnd
!endif

!macro customInstall
  CreateDirectory "$LOCALAPPDATA\Fox CLI\logs"
  FileOpen $1 "$LOCALAPPDATA\Fox CLI\logs\installer-wsl-dependencies.log" a
  IfErrors fox_dependencies_nsis_log_ready
  ${If} $FoxDependenciesEnabled == ${BST_CHECKED}
    FileWrite $1 "NSIS: dependency checkbox checked; starting helper.$\r$\n"
  ${Else}
    FileWrite $1 "NSIS: dependency checkbox unchecked; helper not started.$\r$\n"
  ${EndIf}
  FileClose $1
  fox_dependencies_nsis_log_ready:
  ${If} $FoxDependenciesEnabled == ${BST_CHECKED}
    InitPluginsDir
    File /oname=$PLUGINSDIR\fox-wsl-dependencies.ps1 "${BUILD_RESOURCES_DIR}\installer\wsl-dependencies.ps1"
    DetailPrint "安装 WSL 运行依赖…（日志保存在 %LOCALAPPDATA%\Fox CLI\logs\installer-wsl-dependencies.log）"
    fox_dependencies_retry:
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -STA -File "$PLUGINSDIR\fox-wsl-dependencies.ps1"'
    Pop $0
    FileOpen $1 "$LOCALAPPDATA\Fox CLI\logs\installer-wsl-dependencies.log" a
    IfErrors fox_dependencies_nsis_result_logged
    FileWrite $1 "NSIS: helper returned exit code $0.$\r$\n"
    FileClose $1
    fox_dependencies_nsis_result_logged:
    ${If} $0 == 2
      DetailPrint "用户跳过了 WSL 运行依赖安装。"
    ${ElseIf} $0 != 0
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "WSL 运行依赖安装未完成。失败原因和详细输出已写入：$\r$\n$LOCALAPPDATA\Fox CLI\logs\installer-wsl-dependencies.log$\r$\n点击重试，或取消并跳过；Codex 仍可使用自带的沙箱组件。" IDRETRY fox_dependencies_retry
    ${EndIf}
  ${EndIf}
!macroend
