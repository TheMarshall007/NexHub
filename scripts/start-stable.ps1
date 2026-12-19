$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot
. (Join-Path $PSScriptRoot 'stable-source.ps1')

$Revision = Get-NexHostMainRevision -ProjectRoot $ProjectRoot
$env:NEXHOST_CHANNEL = 'stable'
$env:DOTENV_CONFIG_PATH = Join-Path $ProjectRoot '.env'
Remove-Item Env:DATA_DIR -ErrorAction SilentlyContinue
Remove-Item Env:WEB_ADMIN_PORT -ErrorAction SilentlyContinue
Get-ChildItem Env: | Where-Object Name -Like 'NEXHOST_FIXTURE_*' | ForEach-Object {
    Remove-Item -LiteralPath "Env:$($_.Name)" -ErrorAction SilentlyContinue
}

. (Join-Path $PSScriptRoot 'data-directory.ps1')
$DataDirectory = Get-NexHostDataDirectory -ProjectRoot $ProjectRoot
$PidPath = Join-Path $DataDirectory 'serverdock.pid'
$ControllerProcess = $null
if (Test-Path -LiteralPath $PidPath -PathType Leaf) {
    try {
        $Lock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
        if (-not $Lock.pid -or -not $Lock.startedAt) { throw 'Registro PID incompleto.' }
        $ControllerProcess = Get-Process -Id ([int]$Lock.pid) -ErrorAction Stop
        $LockStartedAt = [DateTimeOffset]::Parse([string]$Lock.startedAt).UtcDateTime
        if ([Math]::Abs(($ControllerProcess.StartTime.ToUniversalTime() - $LockStartedAt).TotalSeconds) -gt 5) {
            throw 'O PID salvo não corresponde ao horário de início do processo.'
        }
    } catch [Microsoft.PowerShell.Commands.ProcessCommandException] {
        $ControllerProcess = $null
    } catch {
        throw "O processo salvo não pôde ser validado com segurança. Confira $PidPath antes de abrir o NexHost."
    }
}

if ($ControllerProcess) {
    Assert-NexHostStableProcess -ProjectRoot $ProjectRoot -DataDirectory $DataDirectory -Revision $Revision -Process $ControllerProcess
} else {
    if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { throw 'npm.cmd não foi encontrado. Reinstale Node.js 24 LTS.' }
    $DistPath = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot 'dist'))
    $AllowedRoot = [System.IO.Path]::GetFullPath($ProjectRoot).TrimEnd('\') + '\'
    if (-not $DistPath.StartsWith($AllowedRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw 'A pasta de build resolvida saiu da raiz do NexHost.'
    }
    if (Test-Path -LiteralPath $DistPath) { Remove-Item -LiteralPath $DistPath -Recurse -Force }
    Write-Host 'Compilando a versão stable a partir da main...'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "Build da main falhou (código $LASTEXITCODE)." }
    if ((Get-NexHostMainRevision -ProjectRoot $ProjectRoot) -ne $Revision) {
        throw 'A main ou os arquivos de código mudaram durante o build. Nenhum controlador foi iniciado; tente novamente.'
    }
    New-Item -ItemType Directory -Path $DataDirectory -Force | Out-Null
    Write-NexHostStableBuildRecord -ProjectRoot $ProjectRoot -DataDirectory $DataDirectory -Revision $Revision | Out-Null
}

& (Join-Path $PSScriptRoot 'start-tray.ps1')
