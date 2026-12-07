; Restyles the one-click progress window (SpiderBanner) into a borderless branded splash.
; Only existing controls are reused: they belong to the UI thread, so they keep painting
; while the install section is busy.

!include "${BUILD_RESOURCES_DIR}\installer\progress.nsh"

!macro foxSplashImage SCALE
  File /oname=$PLUGINSDIR\fox-splash-${SCALE}.bmp "${BUILD_RESOURCES_DIR}\installer\splash-${SCALE}.bmp"
!macroend

!macro foxSplash
  Push $0 ; window
  Push $1 ; banner dialog
  Push $2 ; control
  Push $3 ; dpi
  Push $4 ; width
  Push $5 ; height
  Push $6 ; bar height
  Push $7
  Push $8
  Push $9

  FindWindow $1 "#32770" "" $hwndparent
  FindWindow $1 "#32770" "" $hwndparent $1
  ${If} $1 <> 0
    !ifdef FOX_SPLASH_DPI
      StrCpy $3 ${FOX_SPLASH_DPI}
    !else
      System::Call 'user32::GetDC(p 0) p .r2'
      System::Call 'gdi32::GetDeviceCaps(p r2, i 88) i .r3'
      System::Call 'user32::ReleaseDC(p 0, p r2)'
    !endif
    IntOp $4 320 * $3
    IntOp $4 $4 / 96
    IntOp $5 183 * $3
    IntOp $5 $5 / 96
    IntOp $6 3 * $3
    IntOp $6 $6 / 96

    InitPluginsDir
    !insertmacro foxSplashImage 100
    !insertmacro foxSplashImage 125
    !insertmacro foxSplashImage 150
    !insertmacro foxSplashImage 175
    !insertmacro foxSplashImage 200
    !insertmacro foxSplashImage 250
    !insertmacro foxSplashImage 300
    ; The smallest artwork that is at least as large as the display scale.
    ${If} $3 <= 96
      StrCpy $7 100
    ${ElseIf} $3 <= 120
      StrCpy $7 125
    ${ElseIf} $3 <= 144
      StrCpy $7 150
    ${ElseIf} $3 <= 168
      StrCpy $7 175
    ${ElseIf} $3 <= 192
      StrCpy $7 200
    ${ElseIf} $3 <= 240
      StrCpy $7 250
    ${Else}
      StrCpy $7 300
    ${EndIf}

    ; Hide the wizard chrome and the stock texts.
    ${ForEach} $8 1 3 + 1
      GetDlgItem $2 $hwndparent $8
      ShowWindow $2 ${SW_HIDE}
    ${Next}
    GetDlgItem $2 $hwndparent 1028
    ShowWindow $2 ${SW_HIDE}
    GetDlgItem $2 $hwndparent 1018
    ShowWindow $2 ${SW_HIDE}
    GetDlgItem $2 $1 1000
    ShowWindow $2 ${SW_HIDE}
    GetDlgItem $2 $1 1001
    ShowWindow $2 ${SW_HIDE}
    GetDlgItem $2 $1 1003
    ShowWindow $2 ${SW_HIDE}

    ; Borderless window, centered on the primary screen, rounded on Windows 11.
    System::Call 'user32::SetWindowLong(p $hwndparent, i -16, i 0x96000000)'
    System::Call 'user32::SetWindowLong(p $hwndparent, i -20, i 0x00040000)'
    System::Call 'user32::GetSystemMetrics(i 0) i .r8'
    System::Call 'user32::GetSystemMetrics(i 1) i .r9'
    IntOp $8 $8 - $4
    IntOp $8 $8 / 2
    IntOp $9 $9 - $5
    IntOp $9 $9 / 2
    System::Call 'user32::SetWindowPos(p $hwndparent, p 0, i r8, i r9, i r4, i r5, i 0x24)'
    System::Call 'dwmapi::DwmSetWindowAttribute(p $hwndparent, i 33, *i 2, i 4)'
    System::Call 'user32::SetWindowPos(p r1, p 0, i 0, i 0, i r4, i r5, i 0x14)'

    ; The stock icon control carries the artwork.
    IntOp $9 $5 - $6
    GetDlgItem $2 $1 1025
    System::Call 'user32::SetWindowLong(p r2, i -16, i 0x5000004E)'
    System::Call 'user32::SetWindowPos(p r2, p 0, i 0, i 0, i r4, i r9, i 0x34)'
    System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\fox-splash-$7.bmp", i 0, i r4, i r9, i 0x2010) p .r8'
    SendMessage $2 0x172 0 $8

    ; Acrylic backdrop (Windows 11 22H2+): dark mode, glass over the whole client area.
    ; Older systems ignore it and show the tinted artwork over black.
    System::Call 'dwmapi::DwmSetWindowAttribute(p $hwndparent, i 20, *i 1, i 4)'
    System::Call '*(i -1, i -1, i -1, i -1) p .r8'
    System::Call 'dwmapi::DwmExtendFrameIntoClientArea(p $hwndparent, p r8)'
    System::Free $8
    System::Call 'dwmapi::DwmSetWindowAttribute(p $hwndparent, i 38, *i 3, i 4)'
    ; The banner dialog paints a light background that would wash out the glass. Move the
    ; artwork and bar onto the main window, where black (transparent on glass) is honored.
    SetCtlColors $hwndparent "" 000000
    GetDlgItem $2 $1 1025
    SetCtlColors $2 "" 000000
    System::Call 'user32::SetParent(p r2, p $hwndparent)'
    ; The accent bar along the bottom edge is a stock static control, driven by progress.nsh.
    GetDlgItem $foxBar $hwndparent 1028
    SendMessage $foxBar ${WM_SETTEXT} 0 "STR:"
    ; Like the artwork: a bitmap control, stretching a solid accent tile to its own size.
    System::Call 'user32::SetWindowLong(p $foxBar, i -16, i 0x5000004E)'
    System::Call 'user32::SetWindowLong(p $foxBar, i -20, i 0)'
    File /oname=$PLUGINSDIR\fox-progress.bmp "${BUILD_RESOURCES_DIR}\installer\progress.bmp"
    System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\fox-progress.bmp", i 0, i 0, i 0, i 0x2010) p .r8'
    SendMessage $foxBar 0x172 0 $8
    StrCpy $foxBarAt 0
    StrCpy $foxBarWidth $4
    StrCpy $foxBarTop $9
    StrCpy $foxBarHeight $6
    System::Call 'user32::SetWindowPos(p $foxBar, p 0, i 0, i r9, i 0, i r6, i 0x54)'
    ShowWindow $1 ${SW_HIDE}
    System::Call 'user32::SetForegroundWindow(p $hwndparent)'
    System::Call 'user32::RedrawWindow(p $hwndparent, p 0, p 0, i 0x185)'
  ${EndIf}

  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
