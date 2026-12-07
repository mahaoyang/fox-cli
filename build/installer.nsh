!include LogicLib.nsh
!include "getProcessInfo.nsh"
!include "${BUILD_RESOURCES_DIR}\installer\splash.nsh"

; Without DPI awareness Windows stretches the installer window and blurs it.
!macro customHeader
  ManifestDPIAware true
!macroend

; The one-click template calls this right after showing its progress window. Defining it
; replaces the default check, so run that check after restyling.
Var pid
!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
      !insertmacro foxSplash
      !insertmacro foxProgress 5
    ${EndIf}
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
!macroend

; Keep electron-builder's registered old-version uninstall flow: it removes the
; previous $INSTDIR recursively before installing the new files. App data is
; explicitly preserved by deleteAppDataOnUninstall=false in package.json; never
; clean user profiles, WSL homes, APPDATA or runtime/configuration data here.

!macro customFiles_x64
  !insertmacro foxProgress 90
!macroend

!macro customInstall
  !insertmacro foxProgress 92
  CreateDirectory "$LOCALAPPDATA\Fox CLI\logs"
  FileOpen $1 "$LOCALAPPDATA\Fox CLI\logs\installer-wsl-dependencies.log" a
  IfErrors fox_dependencies_nsis_log_ready
  FileWrite $1 "NSIS: starting quiet WSL dependency setup.$\r$\n"
  FileClose $1
  fox_dependencies_nsis_log_ready:
  InitPluginsDir
  File /oname=$PLUGINSDIR\fox-wsl-dependencies.ps1 "${BUILD_RESOURCES_DIR}\installer\wsl-dependencies.ps1"
  DetailPrint "检查并安装 WSL 运行依赖…"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -NonInteractive -File "$PLUGINSDIR\fox-wsl-dependencies.ps1"'
  Pop $0
  FileOpen $1 "$LOCALAPPDATA\Fox CLI\logs\installer-wsl-dependencies.log" a
  IfErrors fox_dependencies_nsis_result_logged
  FileWrite $1 "NSIS: dependency helper exit code $0.$\r$\n"
  FileClose $1
  fox_dependencies_nsis_result_logged:
  ${If} $0 == 0
    DetailPrint "WSL 运行依赖检查完成。"
  ${Else}
    DetailPrint "WSL 依赖未安装或无需安装；详情见用户日志目录。"
  ${EndIf}
  !insertmacro foxProgress 100
!macroend
