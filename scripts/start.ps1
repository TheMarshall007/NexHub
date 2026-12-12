$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$EntryPoint = Join-Path $ProjectRoot 'dist\index.js'

if (-not (Test-Path -LiteralPath $EntryPoint -PathType Leaf)) {
    throw 'Build ausente. Execute npm.cmd run build antes de iniciar o ServerDock.'
}

$NodePath = (Get-Command node.exe -ErrorAction Stop).Source
$PidPath = Join-Path $ProjectRoot 'data\serverdock.pid'
$LogDirectory = Join-Path $ProjectRoot 'data\logs'
New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
$LogStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$StdoutPath = Join-Path $LogDirectory "serverdock-$LogStamp.stdout.log"
$StderrPath = Join-Path $LogDirectory "serverdock-$LogStamp.stderr.log"
if (Test-Path -LiteralPath $PidPath) {
    try {
        $Lock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
        Get-Process -Id ([int]$Lock.pid) -ErrorAction Stop | Out-Null
        throw "ServerDock já está em execução no PID $($Lock.pid)."
    }
    catch [Microsoft.PowerShell.Commands.ProcessCommandException] {
        Remove-Item -LiteralPath $PidPath -Force -ErrorAction SilentlyContinue
    }
    catch {
        if ($_.Exception.Message -like 'ServerDock já está em execução*') { throw }
        throw 'O PID salvo não pôde ser validado. Confira data\serverdock.pid manualmente.'
    }
}

$Process = Start-Process -FilePath $NodePath -ArgumentList ('"{0}"' -f $EntryPoint) -WorkingDirectory $ProjectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $StdoutPath -RedirectStandardError $StderrPath
Write-Output "NexHost iniciado. PID inicial: $($Process.Id). Logs: $LogDirectory"
