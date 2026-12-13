@echo off
rem THE EYE - launcher. Opens the film in its own Chrome/Edge window (builds dist	he-eye.html first if needed).
rem The first start compiles the storm shader for your GPU: about a minute, with a progress message.
cd /d "%~dp0"
python tools\play.py %*
if errorlevel 1 pause
