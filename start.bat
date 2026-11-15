@echo off
chcp 65001 >nul
title Pharmacy System - نظام الصيدلية
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js غير مثبت. ثبّته من الملف المرفق أو من https://nodejs.org ثم أعد المحاولة.
  echo Node.js is not installed. Install the LTS version from https://nodejs.org
  pause
  exit /b 1
)
rem Open the app in the browser after the server starts.
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:3000"
node --disable-warning=ExperimentalWarning server\index.js
pause
