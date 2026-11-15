@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Usage: double-click to back up into the "backups" folder,
rem or drag a USB drive / folder onto this file to also copy the backup there.
node --disable-warning=ExperimentalWarning scripts\backup.js %1
pause
