@echo off
rem Starts HomeStudio with the Node, ffmpeg and Chrome in this folder. Closing this window stops it.
setlocal
title HomeStudio
cd /d "%~dp0"
set "HOMESTUDIO_HOME=%CD%"
set "PATH=%CD%\runtime;%CD%\vendor\ffmpeg\win32-x64;%PATH%"
echo HomeStudio runs in this window. Keep it open while you work; closing it stops HomeStudio.
"%CD%\runtime\node.exe" main.mjs
if errorlevel 1 pause
