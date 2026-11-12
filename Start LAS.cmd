@echo off
cd /d "%~dp0"
call npm run build
if errorlevel 1 exit /b 1
rem The port is .env's PORT, as the server's (server/config.mjs).
set "PORT="
if exist .env for /f "usebackq eol=# tokens=1,* delims==" %%a in (".env") do if /i "%%a"=="PORT" set "PORT=%%b"
if not defined PORT (echo PORT is not set in .env & exit /b 1)
start "" http://127.0.0.1:%PORT%
call npm start
