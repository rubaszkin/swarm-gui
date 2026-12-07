@echo off
rem Start swarm-monitor in the background, independent of any CLI session.
rem Usage: start.cmd [repo path] [extra args]   (stop: stop.cmd)
set REPO=%~1
if "%REPO%"=="" set REPO=%CD%
set PYTHONIOENCODING=utf-8
start "swarm-monitor" /min pythonw "%~dp0swarm_monitor.py" --project "%REPO%" %2 %3 %4 %5 %6 %7 %8
ping -n 3 127.0.0.1 >nul
start "" http://127.0.0.1:8377
