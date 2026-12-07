@echo off
rem Stop the background swarm-monitor server (the process listening on port 8377 or %1).
set PORT=%~1
if "%PORT%"=="" set PORT=8377
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do taskkill /PID %%p /F
