param([switch]$ConfirmedFromTray)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$dataDirectoryScript = Join-Path $PSScriptRoot 'data-directory.ps1'
. $dataDirectoryScript
$DataDirectory = Get-NexHostDataDirectory -ProjectRoot $ProjectRoot
$PidPath = Join-Path $DataDirectory 'serverdock.pid'
if (-not (Test-Path -LiteralPath $PidPath)) {
    Write-Output 'NexHost não possui arquivo PID ativo.'
    exit 0
}

$Lock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
if (-not $Lock.startedAt) { throw 'O registro PID não tem horário de início; não encerrei o processo por segurança.' }
$ProcessId = [int]$Lock.pid
$Process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
if (-not $Process) {
    Remove-Item -LiteralPath $PidPath -Force -ErrorAction SilentlyContinue
    Write-Output 'O processo já encerrou; removi o PID obsoleto.'
    exit 0
}

$BundledNodePath = Join-Path $ProjectRoot 'runtime\node.exe'
if (Test-Path -LiteralPath $BundledNodePath -PathType Leaf) {
    $NodePath = $BundledNodePath
} else {
    $NodePath = (Get-Command node.exe -ErrorAction Stop).Source
}
try { $ImagePath = $Process.Path } catch { $ImagePath = $null }
if (-not $ImagePath) { throw "Não consegui confirmar o executável do PID $ProcessId. Não encerrei o processo." }
if (-not [string]::Equals($ImagePath, $NodePath, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "O PID $ProcessId pertence a outro executável. Não encerrei o processo."
}

$StartedAt = [DateTimeOffset]::Parse([string]$Lock.startedAt).UtcDateTime
if ([Math]::Abs(($Process.StartTime.ToUniversalTime() - $StartedAt).TotalSeconds) -gt 30) {
    throw "O PID $ProcessId não corresponde ao horário de início salvo. Não encerrei o processo."
}

if (-not $ConfirmedFromTray) {
    $Answer = Read-Host "Isso encerra somente o bot Node.js (PID $ProcessId); servidores de jogos ficam ativos. Digite STOP para continuar"
    if ($Answer -cne 'STOP') { Write-Output 'Cancelado.'; exit 0 }
}
Stop-Process -Id $ProcessId -Confirm:$false
$Deadline = (Get-Date).AddSeconds(15)
do {
    $RemainingProcess = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $RemainingProcess) { break }
    Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $Deadline)

if ($RemainingProcess) {
    throw "The NexHost controller (PID $ProcessId) is still running after 15 seconds. No game server was stopped."
}

try {
    $CurrentLock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
    if ([int]$CurrentLock.pid -eq $ProcessId -and [string]$CurrentLock.startedAt -eq [string]$Lock.startedAt) {
        Remove-Item -LiteralPath $PidPath -Force
    }
} catch {
    # The controller is confirmed stopped. A stale PID file is safe to clean
    # on the next launch if this best-effort cleanup fails.
}
Write-Output 'Solicitação de encerramento do bot enviada. Servidores de jogos não foram encerrados.'
