@echo off
chcp 65001 >nul
title Pharmacy System update - تحديث نظام الصيدلية
cd /d "%~dp0"
rem Downloads the latest version of the system from GitHub.
rem Only the program files change: the data (data\) and backups (backups\) folders are never touched.

where git >nul 2>nul
if errorlevel 1 (
  echo Git غير مثبت. ثبّته من https://git-scm.com/download/win ثم أعد المحاولة.
  echo Git is not installed. Install it from https://git-scm.com/download/win
  pause
  exit /b 1
)
if not exist ".git" (
  echo هذا المجلد غير مرتبط بـ GitHub. راجع قسم "التحديث من GitHub" في ملف INSTALL.md.
  echo This folder is not linked to GitHub. See "Updating from GitHub" in INSTALL.md.
  pause
  exit /b 1
)

echo أغلق نافذة النظام السوداء (الخادم) قبل المتابعة.
echo Close the system's server window before continuing.
pause

rem Safety copy of the database before the new version runs (it may upgrade the database on first start).
where node >nul 2>nul
if not errorlevel 1 if exist "data" (
  echo.
  echo جارِ أخذ نسخة احتياطية... / Backing up...
  node --disable-warning=ExperimentalWarning scripts\backup.js
)

echo.
echo جارِ تنزيل التحديث... / Downloading the update...
git pull --ff-only origin main
if errorlevel 1 (
  echo.
  echo فشل التحديث. تأكد من الاتصال بالإنترنت. إذا عُدّلت ملفات النظام على هذا الجهاز يدوياً فلن يكتمل التحديث.
  echo Update failed. Check the internet connection. It also stops if program files were edited on this computer.
  pause
  exit /b 1
)

echo.
echo تم التحديث بنجاح. شغّل النظام من جديد بـ start.bat
echo Updated. Start the system again with start.bat
pause
