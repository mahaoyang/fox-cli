; One progress bar for the whole install, owned by us. NSIS counts instructions and 7-Zip
; restarts from zero, so neither raw value is shown. The bar is a plain static control that
; belongs to the UI thread, widened stage by stage and never moved backwards:
;   5 started, 10-85 unpacking, 90 files copied, 92 WSL dependencies, 100 done.
!ifndef BUILD_UNINSTALLER
  Var foxBar
  Var foxBarAt
  Var foxBarWidth
  Var foxBarTop
  Var foxBarHeight

  ; Stack: percent. Does nothing in silent installs, where no bar exists.
  Function foxProgressTo
    Exch $0
    Push $1
    ${If} $foxBar != ""
    ${AndIf} $0 > $foxBarAt
      StrCpy $foxBarAt $0
      IntOp $1 $foxBarWidth * $0
      IntOp $1 $1 / 100
      System::Call 'user32::SetWindowPos(p $foxBar, p 0, i 0, i $foxBarTop, i r1, i $foxBarHeight, i 0x14)'
      System::Call 'user32::InvalidateRect(p $foxBar, p 0, i 1)'
    ${EndIf}
    Pop $1
    Pop $0
  FunctionEnd

  ; Nsis7z callback. Stack: completed bytes, total bytes.
  Function foxExtractProgress
    Exch $0
    Exch
    Exch $1
    Push $2
    ${If} $1 != 0
      System::Int64Op $0 * 75
      Pop $2
      System::Int64Op $2 / $1
      Pop $2
      IntOp $2 $2 + 10
      Push $2
      Call foxProgressTo
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd
!endif

!macro foxProgress PERCENT
  Push ${PERCENT}
  Call foxProgressTo
!macroend

; scripts/build-windows.mjs points the template's unpack calls here.
!macro foxExtract FILE
  GetFunctionAddress $R9 foxExtractProgress
  Nsis7z::ExtractWithCallback "${FILE}" $R9
!macroend
