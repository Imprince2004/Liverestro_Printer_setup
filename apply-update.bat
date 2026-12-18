@echo off
cd /d "%~dp0"
echo ==============================================
echo   Printer Bridge Update - Table Number Fix
echo ==============================================

net session >nul 2>&1
if %errorLevel% neq 0 (
    echo Requesting Administrator privileges...
    powershell -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

powershell.exe -ExecutionPolicy Bypass -NoProfile -File "%~dp0apply-update.ps1"
