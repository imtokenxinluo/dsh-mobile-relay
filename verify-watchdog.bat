@echo off
setlocal
set F=D:\tool\claude_code\dsh-mobile-relay\verify-watchdog.log
echo ==== verify start %date% %time% ==== >> "%F%"
for /L %%i in (1,1,14) do (
  set LINE=
  for /f "usebackq delims=" %%a in (`powershell -NoProfile -Command "((Get-NetTCPConnection -LocalPort 3080 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).LocalAddress)"`) do set LINE=%%a
  echo [%time%] listener=!LINE! >> "%F%"
  ping -n 4 127.0.0.1 >nul
)
echo ==== verify end %date% %time% ==== >> "%F%"
