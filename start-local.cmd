@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 22 or newer.
  pause
  exit /b 1
)
if not exist "package.json" (
  echo package.json is missing. Run the launcher from the project folder.
  pause
  exit /b 1
)
if not exist "node_modules\@whiskeysockets\baileys\package.json" goto install
if not exist "node_modules\sharp\package.json" goto install
if not exist "node_modules\youtube-dl-exec\bin\yt-dlp.exe" goto install
goto menu

:install
echo Installing Lijaz Bot dependencies...
if exist "package-lock.json" goto install_locked
call npm.cmd install
goto install_done

:install_locked
call npm.cmd ci

:install_done
if errorlevel 1 (
  echo Installation failed. Check the npm error above.
  pause
  exit /b 1
)

:menu
cls
echo ========================================
echo            LIJAZ BOT LOGIN
echo ========================================
echo  1. Login with Pairing Code
echo  2. Login with QR Code
echo  3. Activate with Session ID (Lijaz!...)
echo ========================================
set "CHOICE="
set /p "CHOICE=Select option (1/2/3): "
set "PAIRING_NUMBER="
set "SESSION_ID="

if "%CHOICE%"=="1" goto pair_mode
if "%CHOICE%"=="2" goto qr_mode
if "%CHOICE%"=="3" goto session_mode
echo Invalid option. Please enter 1, 2, or 3.
timeout /t 2 >nul
goto menu

:pair_mode
set /p "PAIRING_NUMBER=Enter WhatsApp number with country code (e.g. 923001234567): "
if not defined PAIRING_NUMBER (
  echo No number was entered.
  pause
  goto menu
)
goto start

:qr_mode
echo QR Code mode selected. Scan the QR code when it appears.
goto start

:session_mode
set /p "SESSION_ID=Paste your Session ID (starts with Lijaz!): "
if not defined SESSION_ID (
  echo No Session ID was entered.
  pause
  goto menu
)
goto start

:start
set LOCAL_WEB=true
echo.
echo Lijaz Bot status: http://localhost:3000
call npm.cmd start
if errorlevel 1 pause
endlocal
