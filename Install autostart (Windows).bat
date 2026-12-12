@echo off
echo This adds SteamIO to your Windows Startup folder so it
echo launches automatically when you log in.
echo.
set /p CONF=Continue? [Y/N]: 
if /i not "%CONF%"=="Y" exit /b 0
set STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup
(
  echo @echo off
  echo start "" pythonw.exe "%~dp0launcher.pyw"
) > "%STARTUP%\SteamIO.bat"
echo.
echo Done! SteamIO will start automatically at login.
echo To undo, delete: %STARTUP%\SteamIO.bat
pause
