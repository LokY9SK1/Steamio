@echo off
title SteamIO - Steam data dashboard
echo.
echo  ============================================
echo   SteamIO - starting up...
echo  ============================================
echo.

set PY=
where python >nul 2>nul && set PY=python
if not defined PY (
  where py >nul 2>nul && set PY=py -3
)
if not defined PY (
  echo  [ERROR] Python 3 was not found on this computer.
  echo.
  echo  Please install Python from https://www.python.org/downloads/
  echo  IMPORTANT: tick "Add python.exe to PATH" during installation.
  echo.
  pause
  exit /b 1
)

echo  Found Python. Starting SteamIO...
echo  Your browser will open automatically at http://127.0.0.1:8737
echo  Keep this window open while using the app. Close it (or press Ctrl+C) to stop.
echo.

%PY% "server\app.py"
pause
