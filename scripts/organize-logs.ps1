param(
    [Parameter(Mandatory = $true)][string]$ProjectRoot,
    [string]$DataDirectory
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = [System.IO.Path]::GetFullPath($ProjectRoot)
$dataDirectoryScript = Join-Path $PSScriptRoot 'data-directory.ps1'
. $dataDirectoryScript
if ([string]::IsNullOrWhiteSpace($DataDirectory)) { $DataDirectory = Get-NexHostDataDirectory -ProjectRoot $ProjectRoot }
$DataDirectory = [System.IO.Path]::GetFullPath($DataDirectory)
$LogRoot = Join-Path $DataDirectory 'logs'
$LegacyLogRoot = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot 'data\logs'))
$ControllerDirectory = Join-Path $LogRoot 'nexhost\controller'
$TrayDirectory = Join-Path $LogRoot 'nexhost\tray'
$ServerDirectory = Join-Path $LogRoot 'servers'
New-Item -ItemType Directory -Path $ControllerDirectory, $TrayDirectory, $ServerDirectory -Force | Out-Null

function Test-ContainsBootstrapToken([string]$FilePath) {
    $reader = $null
    try {
        $reader = [System.IO.File]::OpenText($FilePath)
        while ($null -ne ($line = $reader.ReadLine())) {
            if ($line -match '(?i)(NexHost local admin token|Copy this local admin token)') { return $true }
        }
        return $false
    }
    catch {
        # If a legacy file cannot be inspected safely, leave it in place.
        return $true
    }
    finally {
        if ($null -ne $reader) { $reader.Dispose() }
    }
}

    $sourceRoots = @($LogRoot)
    if (-not [string]::Equals($LegacyLogRoot, $LogRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        $sourceRoots += $LegacyLogRoot
    }

    foreach ($sourceRoot in $sourceRoots) {
        foreach ($file in Get-ChildItem -LiteralPath $sourceRoot -File -ErrorAction SilentlyContinue) {
            $destinationDirectory = $null
            $destinationName = $file.Name
            if ($file.Name -match '^serverdock-\d{8}-\d{6}\.(stdout|stderr)\.log$') {
                $destinationDirectory = $ControllerDirectory
                $destinationName = $file.Name -replace '^serverdock-', 'controller-'
            }
            elseif ($file.Name -match '^tray-\d{8}-\d{6}\.(stdout|stderr)\.log$') {
                $destinationDirectory = $TrayDirectory
                $destinationName = $file.Name -replace '^tray-', 'tray-action-'
            }
            elseif ($file.Name -eq 'tray-shutdown.jsonl') {
                $destinationDirectory = $TrayDirectory
                $destinationName = 'shutdown.jsonl'
            }

            if ($null -eq $destinationDirectory) { continue }
            if (Test-ContainsBootstrapToken -FilePath $file.FullName) {
                Write-Warning "Log legado preservado no local original por segurança: $($file.Name)"
                continue
            }

            $destination = Join-Path $destinationDirectory $destinationName
            if (Test-Path -LiteralPath $destination) {
                Write-Warning "Log legado preservado porque o destino já existe: $($file.Name)"
                continue
            }
            try {
                Move-Item -LiteralPath $file.FullName -Destination $destination -ErrorAction Stop
            }
            catch {
                Write-Warning "Não foi possível organizar o log $($file.Name); ele foi mantido no local original."
            }
        }
    }
