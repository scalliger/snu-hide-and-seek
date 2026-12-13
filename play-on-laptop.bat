@echo off
rem Opens SNU Hide & Seek on this laptop. Keep this window open while you play.
cd /d "%~dp0"
title SNU Hide and Seek - keep this window open

py -c "pass" >nul 2>nul && (py serve.py & goto end)
python -c "pass" >nul 2>nul && (python serve.py & goto end)

rem No Python: use PowerShell, which every Windows PC has.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1"

:end
pause
