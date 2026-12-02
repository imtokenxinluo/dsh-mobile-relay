@echo off
set LOG=D:\tool\claude_code\dsh-mobile-relay\switch.log
echo [%date% %time%] killing DSH 20124 >> "%LOG%"
taskkill /PID 20124 /F >> "%LOG%" 2>&1
echo [%date% %time%] waiting for watchdog >> "%LOG%"
ping -n 31 127.0.0.1 >nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*client.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >> "%LOG%" 2>&1
echo [%date% %time%] restarting tunnel client >> "%LOG%"
start "" wscript.exe //B "D:\tool\claude_code\dsh-mobile-relay\start-client-hidden.vbs"
ping -n 12 127.0.0.1 >nul
curl.exe -s -m 8 http://8.137.217.147:8081/_relay/health >> "%LOG%" 2>&1
echo. >> "%LOG%"
