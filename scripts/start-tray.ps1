$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$TrayScript = Join-Path $PSScriptRoot 'tray-app.ps1'
$PowerShell = (Get-Command powershell.exe -ErrorAction Stop).Source
$Arguments = '-NoProfile -STA -ExecutionPolicy Bypass -File "{0}" -ProjectRoot "{1}"' -f $TrayScript, $ProjectRoot
Start-Process -FilePath $PowerShell -ArgumentList $Arguments -WorkingDirectory $ProjectRoot -WindowStyle Hidden
