@echo off
setlocal enabledelayedexpansion
title Cadence - First-Time Install & Start
cd /d "%~dp0"

echo ==================================================
echo   Cadence - First-Time Setup ^& Launcher
echo ==================================================
echo.

REM 1. Check / Install Node.js
where node >nul 2>&1
if errorlevel 1 (
    echo [1/4] Node.js not found. Attempting automatic install via winget...
    where winget >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] Node.js and winget were not found.
        echo Opening https://nodejs.org/ so you can install Node.js LTS, then re-run this file.
        start "" "https://nodejs.org/"
        pause
        exit /b 1
    )
    winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
    if errorlevel 1 (
        echo [ERROR] Automatic Node.js installation failed. Please install Node.js LTS manually from https://nodejs.org/
        start "" "https://nodejs.org/"
        pause
        exit /b 1
    )
    echo [INFO] Node.js installed. Please close and re-run this script so the updated PATH takes effect.
    pause
    exit /b 0
) else (
    for /f "tokens=*" %%v in ('node -v') do set NODE_VER=%%v
    echo [1/4] Node.js detected: !NODE_VER!
)

REM 2. Ensure .env exists
if not exist ".env" (
    if exist ".env.example" (
        copy /Y ".env.example" ".env" >nul
        echo [2/4] Created .env from .env.example.
        echo       ^(Optional^) Edit .env to add your FREE_LLM_API_KEY, GEMINI_API_KEY, or GMAIL_APP_PASSWORD.
    ) else (
        echo [2/4] No .env.example found; skipping .env creation.
    )
) else (
    echo [2/4] Existing .env found.
)

REM 3. Install npm packages
echo [3/4] Installing Node.js dependencies ^(npm install^)...
call npm install
if errorlevel 1 (
    echo [ERROR] npm install failed. Check your internet connection and try again.
    pause
    exit /b 1
)

REM 4. Install Playwright Chromium for portal browser agent
echo [4/4] Installing Playwright Chromium browser ^(for portal login ^& auto-apply^)...
call npx playwright-core install chromium
if errorlevel 1 (
    echo [WARN] Playwright Chromium install returned a warning/error. If Chrome or Edge is installed, Cadence can still use it.
)

echo.
echo [OK] Installation complete! Launching Cadence...
echo.
call "%~dp0Start Cadence.bat"
