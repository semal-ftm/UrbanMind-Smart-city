@echo off
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.11 or newer is required. Install it from https://www.python.org/downloads/
  pause
  exit /b 1
)
if not exist .venv (
  echo Creating a virtual environment and installing packages - first run only...
  python -m venv .venv
  .venv\Scripts\python -m pip install --upgrade pip
  .venv\Scripts\python -m pip install -r requirements.txt
)
if not exist .env copy .env.example .env >nul
echo UrbanMind-X agent backend: http://127.0.0.1:8000  (API docs at /docs)
.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
pause
