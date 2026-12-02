@echo off
setlocal
title DSH Stream Client
rem ??????????????? client.mjs ???????????
set SERVER=http://8.137.217.147:8082
set TOKEN=CHANGE-ME-STREAM-TOKEN
set LOG=D:\tool\claude_code\dsh-mobile-relay\stream-client.log

:loop
echo [%date% %time%] connecting %SERVER% to http://127.0.0.1:3080 >> "%LOG%"
D:\tool\node\node.exe D:\tool\claude_code\dsh-mobile-relay\client-stream.mjs --server %SERVER% --token %TOKEN% --target http://127.0.0.1:3080 --parallel 40 >> "%LOG%" 2>&1
echo [%date% %time%] exited, retry in 5s >> "%LOG%"
ping -n 6 127.0.0.1 >nul
goto loop
