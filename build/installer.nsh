!macro customInstall
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-1:(OI)(CI)(RX)"'
  Pop $0
  ${If} $0 != "0"
    SetErrorLevel 1
    MessageBox MB_OK|MB_ICONSTOP "Setup could not grant the Windows sandbox read access to the installation folder." /SD IDOK
    Abort
  ${EndIf}
!macroend
