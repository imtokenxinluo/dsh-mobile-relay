@echo off
title DSH Relay Client
setlocal
set SERVER=http://8.137.217.147:8081
set TOKEN=xwj-odXaeBk8aQnHz6S3fNvByPDsWMBd
set TARGET=http://192.168.1.5:3080
set LOG=D:\tool\claude_code\dsh-mobile-relay\relay-client.log
:loop
echo [%date% %time%] connecting %SERVER% >> "%LOG%"
D:\tool\node\node.exe D:\tool\claude_code\dsh-mobile-relay\client.mjs --server %SERVER% --token %TOKEN% --target %TARGET% --parallel 12 >> "%LOG%" 2>&1
echo [%date% %time%] exited, retry in 5s >> "%LOG%"
timeout /t 5 /nobreak >nul
goto loop
