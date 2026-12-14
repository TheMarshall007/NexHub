param([Parameter(Mandatory = $true)][ValidateSet('stable', 'development')][string]$Channel)

$ErrorActionPreference = 'Stop'
$InstallRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$ExpectedRoot = [System.IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA "Programs\NexHost\$Channel"))
if (-not [string]::Equals($InstallRoot, $ExpectedRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'O local do aplicativo não corresponde à instalação NexHost esperada; nada foi removido.'
}
$Name = if ($Channel -eq 'stable') { 'NexHost' } else { 'NexHost Development' }
$Answer = (New-Object -ComObject WScript.Shell).Popup(
    "Remover os arquivos do aplicativo $Name? Configurações, banco de dados, backups e saves permanecerão no disco.",
    0,
    'Desinstalar NexHost',
    4 + 32
)
if ($Answer -ne 6) { exit 0 }

$StopScript = Join-Path $PSScriptRoot 'stop.ps1'
if (Test-Path -LiteralPath $StopScript -PathType Leaf) {
    $ProfileRoot = Join-Path $env:LOCALAPPDATA "NexHost\$Channel"
    $env:NEXHOST_CHANNEL = $Channel
    $env:DOTENV_CONFIG_PATH = Join-Path $ProfileRoot '.env'
    $PointerPath = Join-Path $ProfileRoot 'data-directory.txt'
    if (Test-Path -LiteralPath $PointerPath -PathType Leaf) { $env:DATA_DIR = (Get-Content -LiteralPath $PointerPath -Raw).Trim() }
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StopScript -ConfirmedFromTray
    if ($LASTEXITCODE -ne 0) { throw 'Não foi possível encerrar com segurança o controlador. Os arquivos foram preservados.' }
}

$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
Remove-ItemProperty -Path $RunKey -Name "NexHost-$Channel" -ErrorAction SilentlyContinue
$StartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\NexHost'
$Shortcut = Join-Path $StartMenu $(if ($Channel -eq 'stable') { 'NexHost.lnk' } else { 'NexHost Development.lnk' })
Remove-Item -LiteralPath $Shortcut -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\NexHost-$Channel" -Recurse -Force -ErrorAction SilentlyContinue

$ProgramsRoot = [System.IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\NexHost')) + [System.IO.Path]::DirectorySeparatorChar
if (-not $InstallRoot.StartsWith($ProgramsRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'A pasta de instalação não está dentro da raiz autorizada; nada foi removido.'
}
Remove-Item -LiteralPath $InstallRoot -Recurse -Force
Write-Output 'Aplicativo removido. Configuração e dados de usuário foram preservados.'
