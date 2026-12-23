@echo off
setlocal EnableExtensions DisableDelayedExpansion
title Restauration Toolityy
rem Erases a whole disk. Must only run from the Windows setup environment.

reg query HKLM\SYSTEM\CurrentControlSet\Control\MiniNT >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Ce script ne fonctionne pas depuis Windows.
  echo  Demarrez le PC sur une cle USB d'installation de Windows, appuyez sur
  echo  Maj+F10, puis lancez-le. Voir LISEZMOI.txt.
  echo.
  pause
  exit /b 1
)

set "HERE=%~dp0"
set "WIM=%HERE%systeme.wim"
if not exist "%WIM%" (
  echo  Fichier introuvable : "%WIM%"
  goto fail
)
set "DP=%TEMP%\toolityy_dp.txt"

rem --- Disk that holds the image: it must never be erased
set "IMGDISK="
> "%DP%" echo select volume %~d0
>>"%DP%" echo list disk
for /f "tokens=1-3" %%a in ('diskpart /s "%DP%"') do if "%%a"=="*" set "IMGDISK=%%c"
if not defined IMGDISK (
  echo  Impossible de savoir sur quel disque se trouve l'image. Rien n'a ete modifie.
  goto fail
)

rem --- Firmware type decides how the disk is prepared
wpeutil UpdateBootInfo >nul 2>&1
set "FW="
for /f "tokens=3" %%a in ('reg query HKLM\SYSTEM\CurrentControlSet\Control /v PEFirmwareType 2^>nul') do set "FW=%%a"
if "%FW%"=="0x1" set "BOOT=BIOS"
if "%FW%"=="0x2" set "BOOT=UEFI"
if not defined BOOT (
  echo  Type de demarrage inconnu. Rien n'a ete modifie.
  goto fail
)

rem --- Two free letters
set "SYS="
set "WIN="
for %%L in (Z Y V U T S R Q P O N M) do if not exist %%L:\ call :letter %%L
if not defined WIN (
  echo  Pas assez de lettres de lecteur libres. Rien n'a ete modifie.
  goto fail
)

:choose
echo.
echo ============================================================
echo   RESTAURATION DE L'IMAGE SYSTEME   (demarrage %BOOT%)
echo ============================================================
> "%DP%" echo list disk
diskpart /s "%DP%"
echo.
echo  Le disque %IMGDISK% contient l'image : il ne peut pas etre choisi.
echo  Taille conseillee : au moins @MIN_GB@ Go.
echo  Attention a ne pas choisir la cle USB d'installation.
echo.
set "DISK="
set /p "DISK=Numero du disque a EFFACER (Entree pour abandonner) : "
if not defined DISK goto cancel
set "BAD="
for /f "delims=0123456789" %%i in ("%DISK%") do set "BAD=1"
if defined BAD goto choose
if %DISK% EQU %IMGDISK% (
  echo  C'est le disque de l'image. Choisissez-en un autre.
  goto choose
)
> "%DP%" echo select disk %DISK%
>>"%DP%" echo detail disk
diskpart /s "%DP%"
if errorlevel 1 goto choose
echo.
echo  TOUT le contenu du disque %DISK% ci-dessus sera DEFINITIVEMENT EFFACE.
set "OK="
set /p "OK=Tapez EFFACER en majuscules pour continuer : "
if not "%OK%"=="EFFACER" goto cancel

> "%DP%" echo select disk %DISK%
>>"%DP%" echo clean
if "%BOOT%"=="UEFI" (
  >>"%DP%" echo convert gpt
  >>"%DP%" echo create partition efi size=260
  >>"%DP%" echo format quick fs=fat32 label=System
  >>"%DP%" echo assign letter=%SYS%
  >>"%DP%" echo create partition msr size=16
) else (
  >>"%DP%" echo convert mbr
  >>"%DP%" echo create partition primary size=500
  >>"%DP%" echo format quick fs=ntfs label=System
  >>"%DP%" echo active
  >>"%DP%" echo assign letter=%SYS%
)
>>"%DP%" echo create partition primary
>>"%DP%" echo format quick fs=ntfs label=Windows
>>"%DP%" echo assign letter=%WIN%
echo.
echo  [1/4] Preparation du disque...
diskpart /s "%DP%"
if errorlevel 1 goto broken
if not exist %WIN%:\ goto broken

echo  [2/4] Copie de l'image (long)...
dism /Apply-Image /ImageFile:"%WIM%" /Index:1 /ApplyDir:%WIN%:\ /CheckIntegrity /NoRpFix
if errorlevel 1 goto broken

echo  [3/4] Reglages...
rem Folders left out of the image are created again, empty
for /d %%U in (%WIN%:\Users\*) do for %%F in (Desktop Documents Downloads Music Pictures Videos) do if not exist "%%U\%%F" mkdir "%%U\%%F"
rem Forget the old disk letters, otherwise Windows may not start as C:
reg load HKLM\TOOLITYY %WIN%:\Windows\System32\config\SYSTEM
if errorlevel 1 goto broken
reg delete HKLM\TOOLITYY\MountedDevices /va /f
reg unload HKLM\TOOLITYY

echo  [4/4] Demarrage...
%WIN%:\Windows\System32\bcdboot.exe %WIN%:\Windows /s %SYS%: /f %BOOT%
if errorlevel 1 goto broken
echo.
echo  TERMINE. Retirez la cle USB, fermez cette fenetre et redemarrez.
pause
exit /b 0

:letter
if defined WIN goto :eof
if defined SYS (set "WIN=%1") else (set "SYS=%1")
goto :eof

:cancel
echo.
echo  Abandon. Rien n'a ete modifie.
pause
exit /b 1

:broken
echo.
echo  ECHEC. Le disque %DISK% a ete efface mais la restauration est incomplete.
echo  Votre image n'a pas ete modifiee : notez le message ci-dessus et recommencez.
pause
exit /b 1

:fail
echo.
pause
exit /b 1
