!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrStr}
!endif

; Keep the notification registration ID in sync with src/shell/main.ts.
; Preserve computers and history by default. Upgrades run the old uninstaller without prompting or deleting data.
; Silent tests use /S to keep data and /S /DELETE-DATA to remove it.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\CLSID\{6B0C2A53-3C0E-4B5E-9B57-2F1D7E8A4C16}"
    DeleteRegKey HKCU "Software\Classes\AppUserModelId\${APP_ID}"
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "/DELETE-DATA" $R1
    IfErrors 0 dm_delete
    ${if} ${FileExists} "$LOCALAPPDATA\DeskMuster\*.*"
      ; Fall back to the Windows display language if window.json has no saved preference.
      ClearErrors
      FileOpen $R0 "$LOCALAPPDATA\DeskMuster\window.json" r
      IfErrors dm_windows
      StrCpy $R1 ""
      FileRead $R0 $R1
      FileClose $R0
      ${UnStrStr} $R2 "$R1" '"language":"zh"'
      StrCmp $R2 "" 0 dm_zh
      ${UnStrStr} $R2 "$R1" '"language":"en"'
      StrCmp $R2 "" dm_windows dm_en
    dm_windows:
      System::Call 'kernel32::GetUserDefaultUILanguage() i .R0'
      IntOp $R0 $R0 & 0x3ff
      IntCmp $R0 4 dm_zh dm_en dm_en
    dm_zh:
      !include "installer-zh.nsh"
      Goto dm_ask
    dm_en:
      StrCpy $R1 "Also delete your DeskMuster computers, task history, results and system images?$\r$\n$\r$\n$LOCALAPPDATA\DeskMuster$\r$\n$\r$\nThis also removes the API keys DeskMuster saved on this PC. You can’t undo this. Choose No to keep everything for the next time you install DeskMuster. Files saved elsewhere won’t be affected."
    dm_ask:
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "$R1" /SD IDNO IDYES dm_delete
    ${endif}
    Goto dm_keep
    dm_delete:
      RMDir /r "$LOCALAPPDATA\DeskMuster"
      ; Keep credential names in sync with the providers in src/backend/models.ts.
      nsExec::Exec '"$SYSDIR\cmd.exe" /C for %k in (openrouter openai anthropic gemini deepseek kimi minimax glm) do "$SYSDIR\cmdkey.exe" /delete:DeskMuster/%k'
      Pop $R0
    dm_keep:
  ${endif}
!macroend
