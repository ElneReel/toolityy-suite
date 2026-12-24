; Removes the right-click entries and the automatic start. Not during an update.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --clean-traces'
  ${EndIf}
!macroend
