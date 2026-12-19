$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot

$Packaged = Test-Path -LiteralPath (Join-Path $ProjectRoot 'channel.txt') -PathType Leaf
$WebIndexPath = Join-Path $ProjectRoot 'web\dist\index.html'
$StableSourceCheckout = -not $Packaged -and $env:NEXHOST_CHANNEL -ne 'development'
if ($StableSourceCheckout) {
    . (Join-Path $PSScriptRoot 'stable-source.ps1')
    $env:NEXHOST_CHANNEL = 'stable'
    $env:DOTENV_CONFIG_PATH = Join-Path $ProjectRoot '.env'
    Remove-Item Env:DATA_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:WEB_ADMIN_PORT -ErrorAction SilentlyContinue
    Get-ChildItem Env: | Where-Object Name -Like 'NEXHOST_FIXTURE_*' | ForEach-Object {
        Remove-Item -LiteralPath "Env:$($_.Name)" -ErrorAction SilentlyContinue
    }
    $StableRevision = Get-NexHostMainRevision -ProjectRoot $ProjectRoot
}

$EntryPoint = Join-Path $ProjectRoot 'dist\index.js'
$StartScript = Join-Path $PSScriptRoot 'start.ps1'
$dataDirectoryScript = Join-Path $PSScriptRoot 'data-directory.ps1'
. $dataDirectoryScript
$DataDirectory = Get-NexHostDataDirectory -ProjectRoot $ProjectRoot
$PidPath = Join-Path $DataDirectory 'serverdock.pid'
$LogOrganizer = Join-Path $PSScriptRoot 'organize-logs.ps1'
& $LogOrganizer -ProjectRoot $ProjectRoot -DataDirectory $DataDirectory
$Port = 3210
if ($env:WEB_ADMIN_PORT -match '^\d+$') { $Port = [int]$env:WEB_ADMIN_PORT }
$EnvPath = $env:DOTENV_CONFIG_PATH
if (-not $EnvPath) { $EnvPath = Join-Path $ProjectRoot '.env' }

if (-not $env:WEB_ADMIN_PORT -and (Test-Path -LiteralPath $EnvPath -PathType Leaf)) {
    $PortLine = Get-Content -LiteralPath $EnvPath | Where-Object { $_ -match '^\s*WEB_ADMIN_PORT\s*=' } | Select-Object -Last 1
    if ($PortLine -and $PortLine -match '^\s*WEB_ADMIN_PORT\s*=\s*"?([0-9]+)') {
        $Port = [int]$Matches[1]
    }
}

if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot 'runtime\node.exe') -PathType Leaf) -and
    -not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'Node.js was not found. Install Node.js 24 LTS and try again.'
}

$ControllerProcessAlreadyRunning = $false
$ControllerProcess = $null
if (Test-Path -LiteralPath $PidPath -PathType Leaf) {
    try {
        $SavedLock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
        $ControllerProcess = Get-Process -Id ([int]$SavedLock.pid) -ErrorAction Stop
        $ControllerProcessAlreadyRunning = $true
    }
    catch [Microsoft.PowerShell.Commands.ProcessCommandException] {
        # Stale PID: the normal startup path will validate it before removing it.
    }
    catch {
        throw "Saved process state could not be validated. Check $PidPath before starting."
    }
}

if ($StableSourceCheckout -and $ControllerProcessAlreadyRunning) {
    Assert-NexHostStableProcess -ProjectRoot $ProjectRoot -DataDirectory $DataDirectory -Revision $StableRevision -Process $ControllerProcess
}

$BuildInputRoots = @(
    (Join-Path $ProjectRoot 'src'),
    (Join-Path $ProjectRoot 'web\src')
)
$BuildInputs = @(
    Get-ChildItem -Path $BuildInputRoots -Recurse -File -Include '*.ts', '*.tsx', '*.js', '*.jsx', '*.css', '*.html' -ErrorAction SilentlyContinue
)
$BuildMetadata = @('package.json', 'package-lock.json', 'tsconfig.json', 'web\tsconfig.json', 'web\vite.config.ts', 'web\index.html') |
    ForEach-Object { Join-Path $ProjectRoot $_ } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
    ForEach-Object { Get-Item -LiteralPath $_ }
$BuildInputs += $BuildMetadata
$BuildOutputs = @(
    (Join-Path $ProjectRoot 'dist'),
    (Join-Path $ProjectRoot 'web\dist')
) |
    Where-Object { Test-Path -LiteralPath $_ -PathType Container } |
    ForEach-Object { Get-ChildItem -LiteralPath $_ -Recurse -File }

$BuildRequired = -not (Test-Path -LiteralPath $EntryPoint -PathType Leaf) -or
    -not (Test-Path -LiteralPath $WebIndexPath -PathType Leaf)
if ($StableSourceCheckout -and -not $ControllerProcessAlreadyRunning) {
    $BuildRequired = -not (Get-NexHostStableBuildRecord -ProjectRoot $ProjectRoot -DataDirectory $DataDirectory -Revision $StableRevision)
} elseif (-not $BuildRequired -and $BuildInputs.Count -gt 0 -and $BuildOutputs.Count -gt 0) {
    $LatestInput = ($BuildInputs | Measure-Object -Property LastWriteTimeUtc -Maximum).Maximum
    $LatestOutput = ($BuildOutputs | Measure-Object -Property LastWriteTimeUtc -Maximum).Maximum
    $BuildRequired = $LatestInput -gt $LatestOutput
}

if ($BuildRequired) {
    if ($Packaged) {
        throw 'O pacote NexHost instalado está incompleto: dist/index.js ou web/dist/index.html está ausente. Reinstale o pacote correto.'
    }
    if ($ControllerProcessAlreadyRunning) {
        Write-Warning 'The source is newer than the compiled build. This running NexHost must be closed and reopened to use the updated version.'
    }
    else {
    if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw 'npm.cmd was not found. Reinstall Node.js 24 LTS.'
    }

    if ($StableSourceCheckout) {
        $DistPath = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot 'dist'))
        $AllowedRoot = [System.IO.Path]::GetFullPath($ProjectRoot).TrimEnd('\') + '\'
        if (-not $DistPath.StartsWith($AllowedRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw 'A pasta de build resolvida saiu da raiz do NexHost.'
        }
        if (Test-Path -LiteralPath $DistPath) { Remove-Item -LiteralPath $DistPath -Recurse -Force }
    }
    Write-Host 'Source changes detected. Building NexHost...'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) {
        throw "Build failed (exit code $LASTEXITCODE)."
    }
    if ($StableSourceCheckout) {
        if ((Get-NexHostMainRevision -ProjectRoot $ProjectRoot) -ne $StableRevision) {
            throw 'A main ou os arquivos de código mudaram durante o build. Nenhum controlador foi iniciado; tente novamente.'
        }
        New-Item -ItemType Directory -Path $DataDirectory -Force | Out-Null
        Write-NexHostStableBuildRecord -ProjectRoot $ProjectRoot -DataDirectory $DataDirectory -Revision $StableRevision | Out-Null
    }
    }
}

$AlreadyRunning = $false
if (Test-Path -LiteralPath $PidPath -PathType Leaf) {
    try {
        $Lock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
        Get-Process -Id ([int]$Lock.pid) -ErrorAction Stop | Out-Null
        $AlreadyRunning = $true
        Write-Host 'NexHost is already running; opening the admin panel.'
    }
    catch [Microsoft.PowerShell.Commands.ProcessCommandException] {
        # Stale PID: the official startup script validates and safely removes it.
    }
    catch {
        throw "Saved process state could not be validated. Check $PidPath before starting."
    }
}

if (-not $AlreadyRunning) {
    & $StartScript
}

$Deadline = (Get-Date).AddSeconds(30)
$Ready = $false
while ((Get-Date) -lt $Deadline) {
    $Client = [System.Net.Sockets.TcpClient]::new()
    try {
        $Connect = $Client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if ($Connect.AsyncWaitHandle.WaitOne(500) -and $Client.Connected) {
            $Response = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/" -TimeoutSec 3 -UseBasicParsing
            if ($Response.StatusCode -eq 200 -and $Response.Content -match '<div id="root"></div>') {
                $Ready = $true
                break
            }
        }
    }
    catch {
        # O serviço ainda pode estar iniciando.
    }
    finally {
        $Client.Dispose()
    }
    Start-Sleep -Milliseconds 500
}

if (-not $Ready) {
    $ProcessStillRunning = $false
    if (Test-Path -LiteralPath $PidPath -PathType Leaf) {
        try {
            $Lock = Get-Content -LiteralPath $PidPath -Raw | ConvertFrom-Json
            Get-Process -Id ([int]$Lock.pid) -ErrorAction Stop | Out-Null
            $ProcessStillRunning = $true
        }
        catch {
            $ProcessStillRunning = $false
        }
    }

    $LogDirectory = Join-Path $DataDirectory 'logs\nexhost\controller'
    $LatestErrorLog = Get-ChildItem -LiteralPath $LogDirectory -Filter 'controller-*.stderr.log' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if (-not $LatestErrorLog) {
        $LegacyLogDirectory = Join-Path $ProjectRoot 'data\logs'
        $LatestErrorLog = Get-ChildItem -LiteralPath $LegacyLogDirectory -Filter 'serverdock-*.stderr.log' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
    }
    if ($LatestErrorLog) {
        Write-Host "Recent NexHost startup errors ($($LatestErrorLog.FullName)):"
        Get-Content -LiteralPath $LatestErrorLog.FullName -Tail 40
    }

    if ($ProcessStillRunning) {
        throw "NexHost process is still running, but the admin panel did not respond on 127.0.0.1:$Port. Review $LogDirectory and .env."
    }
    throw "NexHost exited before the admin panel became available. Review the startup output above and $LogDirectory."
}

Start-Process "http://127.0.0.1:$Port/"
Write-Host 'NexHost admin panel opened in your browser.'
