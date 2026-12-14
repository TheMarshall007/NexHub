$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$EntryPoint = Join-Path $ProjectRoot 'dist\index.js'

if (-not (Test-Path -LiteralPath $EntryPoint -PathType Leaf)) {
    throw 'Build ausente. Execute npm.cmd run build antes de iniciar o NexHost.'
}

$BundledNodePath = Join-Path $ProjectRoot 'runtime\node.exe'
if (Test-Path -LiteralPath $BundledNodePath -PathType Leaf) {
    $NodePath = $BundledNodePath
} else {
    $NodePath = (Get-Command node.exe -ErrorAction Stop).Source
}
$ConfigPath = $env:DOTENV_CONFIG_PATH
if (-not $ConfigPath) { $ConfigPath = Join-Path $ProjectRoot '.env' }
if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) { $env:DOTENV_CONFIG_PATH = $ConfigPath }
$dataDirectoryScript = Join-Path $PSScriptRoot 'data-directory.ps1'
. $dataDirectoryScript
$DataDirectory = Get-NexHostDataDirectory -ProjectRoot $ProjectRoot
$PidPath = Join-Path $DataDirectory 'serverdock.pid'
$LogOrganizer = Join-Path $PSScriptRoot 'organize-logs.ps1'
& $LogOrganizer -ProjectRoot $ProjectRoot -DataDirectory $DataDirectory
$LogDirectory = Join-Path $DataDirectory 'logs\nexhost\controller'
New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
$LogStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$StdoutPath = Join-Path $LogDirectory "controller-$LogStamp.stdout.log"
$StderrPath = Join-Path $LogDirectory "controller-$LogStamp.stderr.log"
if (Test-Path -LiteralPath $PidPath) {
    try {
        $Lock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
        Get-Process -Id ([int]$Lock.pid) -ErrorAction Stop | Out-Null
        throw "NexHost já está em execução no PID $($Lock.pid)."
    }
    catch [Microsoft.PowerShell.Commands.ProcessCommandException] {
        Remove-Item -LiteralPath $PidPath -Force -ErrorAction SilentlyContinue
    }
    catch {
        if ($_.Exception.Message -like 'NexHost já está em execução*') { throw }
        throw "O PID salvo não pôde ser validado. Confira $PidPath manualmente."
    }
}

$Process = Start-Process -FilePath $NodePath -ArgumentList ('"{0}"' -f $EntryPoint) -WorkingDirectory $ProjectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $StdoutPath -RedirectStandardError $StderrPath
Write-Output "NexHost iniciado. PID inicial: $($Process.Id). Logs: $LogDirectory"
