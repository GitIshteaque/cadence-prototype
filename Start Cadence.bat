@echo off
setlocal enabledelayedexpansion
title Cadence - Start
cd /d "%~dp0"

echo ==================================================
echo   Cadence - Local Start
echo ==================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is not installed on this computer.
    echo Please run "Install & Start Cadence.bat" first.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [ERROR] Dependencies are not installed yet ^(node_modules missing^).
    echo Please run "Install & Start Cadence.bat" first.
    pause
    exit /b 1
)

if not exist ".env" (
    if exist ".env.example" (
        copy /Y ".env.example" ".env" >nul
        echo [INFO] Created .env from .env.example. Add your API keys in .env if needed.
    )
)

REM Helper to open Cadence in Chrome with CDP port 9222 enabled so automation uses tabs in the same browser window
set "CHROME_EXE="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME_EXE if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME_EXE=%LocalAppData%\Google\Chrome\Application\chrome.exe"

REM Check if Cadence is already running on port 3000
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:3000/api/pipeline/modules' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if %errorlevel% equ 0 (
    echo [INFO] Cadence is already running on http://localhost:3000
    goto open_browser
)

echo [INFO] Starting Cadence server on http://localhost:3000 ...
start "Cadence Server (Keep Open)" cmd /c "cd /d "%~dp0" && npm run dev"

echo [INFO] Waiting for server to become ready...
set /a tries=0
:wait_loop
set /a tries+=1
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:3000/api/pipeline/modules' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if %errorlevel% equ 0 (
    echo [OK] Cadence is ready!
    goto open_browser
)
if %tries% geq 30 (
    echo [WARN] Server is taking longer than expected. Check the "Cadence Server" window for details.
    goto open_browser
)
timeout /t 1 /nobreak >nul
goto wait_loop

:open_browser
start "" "http://localhost:3000"
timeout /t 2 >nul
exit /b 0
