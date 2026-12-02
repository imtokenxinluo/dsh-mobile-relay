@echo off
ping -n 16 127.0.0.1 >nul
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "((Get-NetTCPConnection -LocalPort 3080 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess)"`) do taskkill /PID %%i /F
