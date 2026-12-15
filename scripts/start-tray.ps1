param([switch]$Background)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$TrayScript = Join-Path $PSScriptRoot 'tray-app.ps1'
$PowerShell = (Get-Command powershell.exe -ErrorAction Stop).Source
$ChannelFile = Join-Path $ProjectRoot 'channel.txt'
$Packaged = Test-Path -LiteralPath $ChannelFile -PathType Leaf
$Channel = if ($Packaged) { (Get-Content -LiteralPath $ChannelFile -Raw).Trim() } elseif ($env:NEXHOST_CHANNEL) { $env:NEXHOST_CHANNEL } else { 'stable' }
if ($Channel -notin @('stable', 'development')) { throw 'Canal NexHost inválido.' }
if ($Packaged -or $env:NEXHOST_CHANNEL) { $env:NEXHOST_CHANNEL = $Channel }
$ProfileRoot = Join-Path $env:LOCALAPPDATA "NexHost\$Channel"
$ConfigPath = if (-not $Packaged -and $env:DOTENV_CONFIG_PATH) {
    [System.IO.Path]::GetFullPath($env:DOTENV_CONFIG_PATH)
} else {
    Join-Path $ProjectRoot '.env'
}
if ($Packaged) {
    New-Item -ItemType Directory -Path $ProfileRoot -Force | Out-Null
    $ConfigPath = Join-Path $ProfileRoot '.env'
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { $ConfigPath = Join-Path $ProjectRoot '.env' }
    $PointerPath = Join-Path $ProfileRoot 'data-directory.txt'
    if (Test-Path -LiteralPath $PointerPath -PathType Leaf) {
        $env:DATA_DIR = (Get-Content -LiteralPath $PointerPath -Raw).Trim()
    }
    $env:WEB_ADMIN_PORT = if ($Channel -eq 'development') { '3211' } else { '3210' }
}
if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
    $env:DOTENV_CONFIG_PATH = $ConfigPath
} elseif ($env:DOTENV_CONFIG_PATH) {
    throw "O arquivo de configuração solicitado não existe: $ConfigPath"
}
if (-not $env:DATA_DIR) {
    $dataDirectoryScript = Join-Path $PSScriptRoot 'data-directory.ps1'
    . $dataDirectoryScript
    $env:DATA_DIR = Get-NexHostDataDirectory -ProjectRoot $ProjectRoot
}
if ($Packaged -and $Channel -eq 'development') {
    $fixtureData = Join-Path $env:DATA_DIR 'dev-fixtures'
    $env:DOTNET_ROOT = Join-Path $ProjectRoot 'fixture-runtime'
    $env:DOTNET_MULTILEVEL_LOOKUP = '0'
    $env:NEXHOST_FIXTURE_RCON_PASSWORD = 'nexhost-local-fixture-only'
    $env:NEXHOST_FIXTURE_PZ_ROOT = Join-Path $fixtureData 'pz\logs'
    $env:NEXHOST_FIXTURE_PZ_MODE = 'pz'
    $env:NEXHOST_FIXTURE_ENSH_ROOT = Join-Path $fixtureData 'ensh\logs'
    $env:NEXHOST_FIXTURE_ENSH_MODE = 'ensh'
}
$Arguments = '-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -ProjectRoot "{1}"' -f $TrayScript, $ProjectRoot
if ($Background) { $Arguments += ' -Background' }
Start-Process -FilePath $PowerShell -ArgumentList $Arguments -WorkingDirectory $ProjectRoot -WindowStyle Hidden
