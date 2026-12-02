@echo off
ping -n 16 127.0.0.1 >nul
taskkill /PID 31572 /F
