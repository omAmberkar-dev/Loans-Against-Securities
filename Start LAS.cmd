@echo off
cd /d "%~dp0"
rem Double-click to start LAS (human, 2026-11-13): gets the latest version (git pull), installs what it
rem needs (npm install), builds the screens for this laptop and starts the LAS server (npm start),
rem opening the browser. All in tools/las.mjs, which says in plain words what went wrong, if anything.
call npm.cmd run las -- start
if errorlevel 1 pause
