@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install the LTS version from https://nodejs.org/.
  pause
  exit /b 1
)
echo Opening the local city explorer at http://127.0.0.1:8080
node server.mjs
pause
