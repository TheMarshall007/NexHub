param([string]$ExistingProjectRoot, [switch]$NoLaunch)

$ErrorActionPreference = 'Stop'
$Payload = Join-Path $PSScriptRoot 'payload'
if (-not (Test-Path -LiteralPath (Join-Path $Payload 'scripts\start-tray.ps1') -PathType Leaf)) {
    throw 'Pacote NexHost ausente. Extraia o ZIP completo antes de instalar.'
}
$Channel = (Get-Content -LiteralPath (Join-Path $Payload 'channel.txt') -Raw).Trim()
if ($Channel -notin @('stable', 'development')) { throw 'Canal de instalação inválido.' }
if ($Channel -eq 'development' -and $ExistingProjectRoot) {
    throw 'A instalação development nunca importa configuração ou dados de produção.'
}
if ($Channel -eq 'stable' -and -not $ExistingProjectRoot -and (Test-Path -LiteralPath 'C:\Projetos\NexHost\.env')) {
    $ExistingProjectRoot = 'C:\Projetos\NexHost'
}

$InstallRoot = Join-Path $env:LOCALAPPDATA "Programs\NexHost\$Channel"
$ProfileRoot = Join-Path $env:LOCALAPPDATA "NexHost\$Channel"
$StartMenuRoot = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\NexHost"
New-Item -ItemType Directory -Path $InstallRoot, $ProfileRoot, $StartMenuRoot -Force | Out-Null
Get-ChildItem -LiteralPath $Payload -Force | Copy-Item -Destination $InstallRoot -Recurse -Force

$ProfileEnv = Join-Path $ProfileRoot '.env'
if (-not (Test-Path -LiteralPath $ProfileEnv)) {
    $SourceEnv = if ($ExistingProjectRoot) { Join-Path $ExistingProjectRoot '.env' } else { $null }
    if ($SourceEnv -and (Test-Path -LiteralPath $SourceEnv -PathType Leaf)) {
        Copy-Item -LiteralPath $SourceEnv -Destination $ProfileEnv
    } else {
        Copy-Item -LiteralPath (Join-Path $Payload '.env.example') -Destination $ProfileEnv
    }
}

$DataPointer = Join-Path $ProfileRoot 'data-directory.txt'
if (Test-Path -LiteralPath $DataPointer -PathType Leaf) {
    $DataDirectory = (Get-Content -LiteralPath $DataPointer -Raw).Trim()
} else {
    if ($ExistingProjectRoot) {
        $ExistingProjectRoot = [System.IO.Path]::GetFullPath($ExistingProjectRoot)
        if (-not (Test-Path -LiteralPath $ExistingProjectRoot -PathType Container)) {
            throw 'A pasta atual do projeto informada não existe.'
        }
        $DataDirectory = Join-Path $ExistingProjectRoot 'data'
        $SourceEnv = Join-Path $ExistingProjectRoot '.env'
        if (Test-Path -LiteralPath $SourceEnv -PathType Leaf) {
            $DataLine = Get-Content -LiteralPath $SourceEnv | Where-Object { $_ -match '^\s*DATA_DIR\s*=' } | Select-Object -Last 1
            if ($DataLine -and $DataLine -match '^\s*DATA_DIR\s*=\s*(.*)$') {
                $ConfiguredData = $Matches[1].Trim().Trim('"').Trim("'")
                if ($ConfiguredData) {
                    $DataDirectory = if ([System.IO.Path]::IsPathRooted($ConfiguredData)) {
                        [System.IO.Path]::GetFullPath($ConfiguredData)
                    } else {
                        [System.IO.Path]::GetFullPath((Join-Path $ExistingProjectRoot $ConfiguredData))
                    }
                }
            }
        }
    } else {
        $DataDirectory = Join-Path $ProfileRoot 'data'
    }
    Set-Content -LiteralPath $DataPointer -Value ([System.IO.Path]::GetFullPath($DataDirectory)) -Encoding utf8
}

$ShortcutPath = Join-Path $StartMenuRoot $(if ($Channel -eq 'stable') { 'NexHost.lnk' } else { 'NexHost Development.lnk' })
$Shell = New-Object -ComObject WScript.Shell
$Shortcut = $Shell.CreateShortcut($ShortcutPath)
$PowerShell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$TrayLauncher = Join-Path $InstallRoot 'scripts\start-tray.ps1'
$Shortcut.TargetPath = $PowerShell
$Shortcut.Arguments = "-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$TrayLauncher`""
$Shortcut.WorkingDirectory = $InstallRoot
$Shortcut.IconLocation = (Join-Path $InstallRoot 'nexhost.ico') + ',0'
$Shortcut.Description = if ($Channel -eq 'stable') { 'NexHost' } else { 'NexHost Development — ambiente isolado' }
$Shortcut.Save()

try {
    $UninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\NexHost-$Channel"
    New-Item -Path $UninstallKey -Force | Out-Null
    Set-ItemProperty -Path $UninstallKey -Name DisplayName -Value $(if ($Channel -eq 'stable') { 'NexHost' } else { 'NexHost Development' })
    Set-ItemProperty -Path $UninstallKey -Name DisplayIcon -Value (Join-Path $InstallRoot 'nexhost.ico')
    Set-ItemProperty -Path $UninstallKey -Name Publisher -Value 'NexHost'
    Set-ItemProperty -Path $UninstallKey -Name UninstallString -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $InstallRoot 'scripts\uninstall-nexhost.ps1')`" -Channel $Channel"
} catch {
    Write-Warning 'O Windows não permitiu registrar o NexHost em Aplicativos instalados; o aplicativo e o atalho foram mantidos.'
}
if (-not $NoLaunch) {
    try { Start-Process -FilePath $PowerShell -ArgumentList $Shortcut.Arguments -WorkingDirectory $InstallRoot -WindowStyle Hidden }
    catch { Write-Warning 'O NexHost foi instalado, mas não foi possível iniciar a bandeja automaticamente. Use o atalho no menu Iniciar.' }
}
Write-Output "NexHost ($Channel) instalado. Os dados existentes permaneceram no diretório: $DataDirectory"
