$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$PidPath = Join-Path $ProjectRoot 'data\serverdock.pid'
if (-not (Test-Path -LiteralPath $PidPath)) {
    Write-Output 'ServerDock está parado.'
    exit 0
}
try {
    $Lock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
    $Process = Get-Process -Id ([int]$Lock.pid) -ErrorAction Stop
    [pscustomobject]@{ Status = 'Running'; PID = $Process.Id; StartedAt = $Lock.startedAt; Executable = $Process.Path }
}
catch {
    Write-Output 'O arquivo PID existe, mas o processo não está ativo ou não pôde ser conferido. Revise data\serverdock.pid.'
}
