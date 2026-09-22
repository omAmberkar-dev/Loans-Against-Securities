@echo off
cd /d "%~dp0"
call npm run build
if errorlevel 1 exit /b 1
start "" http://127.0.0.1:3016
call npm start
