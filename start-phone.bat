@echo off
chcp 65001 >nul
title Pharmacy System (phone access) - نظام الصيدلية
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js غير مثبت. ثبّته من https://nodejs.org ثم أعد المحاولة.
  echo Node.js is not installed. Install the LTS version from https://nodejs.org
  pause
  exit /b 1
)
rem Find this PC's Tailscale address so the phone (also on Tailscale) can connect.
set "TS=tailscale"
where tailscale >nul 2>nul
if errorlevel 1 set "TS=%ProgramFiles%\Tailscale\tailscale.exe"
set "TSIP="
for /f "usebackq delims=" %%i in (`"%TS%" ip -4 2^>nul`) do if not defined TSIP set "TSIP=%%i"
if not defined TSIP (
  echo تعذر الحصول على عنوان Tailscale. تأكد أن Tailscale يعمل ومسجل الدخول ثم أعد المحاولة.
  echo Could not get the Tailscale address. Make sure Tailscale is running and signed in.
  pause
  exit /b 1
)
rem Listen on this computer and on the private Tailscale network only (not the local Wi-Fi).
set "HOST=127.0.0.1,%TSIP%"
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:3000"
node --disable-warning=ExperimentalWarning server\index.js
pause
