@echo off
setlocal
set "PROJECT_ROOT=%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PROJECT_ROOT%scripts\start-development.ps1" -Watch
if errorlevel 1 (
  echo.
  echo O NexHost Development nao foi aberto. Leia a mensagem acima para corrigir o problema.
  pause
)
endlocal
