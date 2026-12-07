@echo off
rem Start swarm-monitor at Windows logon (no console, no CLI needed). Undo: delete the shortcut it prints.
rem Usage: install-autostart.cmd <repo path> [extra args]
if "%~1"=="" (echo Usage: install-autostart.cmd ^<repo path^> [extra args] & exit /b 1)
set LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\swarm-monitor.lnk
for /f "delims=" %%i in ('where pythonw') do (set PYW=%%i & goto found)
echo pythonw not found & exit /b 1
:found
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('%LNK%'); $s.TargetPath='%PYW%'.Trim(); $s.Arguments='\"%~dp0swarm_monitor.py\" --project \"%~1\" %2 %3 %4 %5 %6'; $s.WorkingDirectory='%~dp0'; $s.Save()"
echo Created %LNK%
