param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('open-nexhost.ps1', 'stop.ps1')]
    [string]$Action,
    [switch]$ConfirmedStop
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ActionPath = Join-Path $PSScriptRoot $Action

try {
    if ($Action -eq 'stop.ps1') {
        if (-not $ConfirmedStop) { throw 'O encerramento pela bandeja exige confirmação explícita.' }
        & $ActionPath -ConfirmedFromTray
    } else {
        & $ActionPath
    }

    # Scripts chamados podem deixar LASTEXITCODE definido por um processo
    # auxiliar; o resultado da ação é o sucesso/falha lançada pelo próprio script.
    exit 0
}
catch {
    [Console]::Error.WriteLine($_.ToString())
    exit 1
}
