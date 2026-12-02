@echo off
setlocal enabledelayedexpansion
set STOPFILE=D:\tool\dsh_data\STOP
set LOG=D:\tool\claude_code\dsh-mobile-relay\watchdog.log
set RUNNER=D:\tool\claude_code\dsh-mobile-relay\dsh-run.bat

:waitfree
if exist "%STOPFILE%" (
  echo [%date% %time%] STOP file found, watchdog exits >> "%LOG%"
  goto end
)
set BUSY=
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "(@(Get-NetTCPConnection -LocalPort 3080 -State Listen -ErrorAction SilentlyContinue)).Count"`) do set BUSY=%%i
if not "%BUSY%"=="0" (
  ping -n 11 127.0.0.1 >nul
  goto waitfree
)

echo [%date% %time%] port free, starting DSH >> "%LOG%"
call "%RUNNER%"
echo [%date% %time%] DSH exited, restart in 5s >> "%LOG%"
ping -n 6 127.0.0.1 >nul
goto waitfree

:end
