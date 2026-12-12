$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot

$EntryPoint = Join-Path $ProjectRoot 'dist\index.js'
$StartScript = Join-Path $PSScriptRoot 'start.ps1'
$PidPath = Join-Path $ProjectRoot 'data\serverdock.pid'
$Port = 3210
$EnvPath = Join-Path $ProjectRoot '.env'

if (Test-Path -LiteralPath $EnvPath -PathType Leaf) {
    $PortLine = Get-Content -LiteralPath $EnvPath | Where-Object { $_ -match '^\s*WEB_ADMIN_PORT\s*=' } | Select-Object -Last 1
    if ($PortLine -and $PortLine -match '^\s*WEB_ADMIN_PORT\s*=\s*"?([0-9]+)') {
        $Port = [int]$Matches[1]
    }
}

if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'Node.js was not found. Install Node.js 24 LTS and try again.'
}

if (-not (Test-Path -LiteralPath $EntryPoint -PathType Leaf)) {
    if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw 'npm.cmd was not found. Reinstall Node.js 24 LTS.'
    }

    Write-Host 'Building NexHost for the first time...'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) {
        throw "Build failed (exit code $LASTEXITCODE)."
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
        throw 'Saved process state could not be validated. Check data\serverdock.pid before starting.'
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

    $LogDirectory = Join-Path $ProjectRoot 'data\logs'
    $LatestErrorLog = Get-ChildItem -LiteralPath $LogDirectory -Filter 'serverdock-*.stderr.log' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if ($LatestErrorLog) {
        Write-Host "Recent NexHost startup errors ($($LatestErrorLog.FullName)):"
        Get-Content -LiteralPath $LatestErrorLog.FullName -Tail 40
    }

    if ($ProcessStillRunning) {
        throw "NexHost process is still running, but the admin panel did not respond on 127.0.0.1:$Port. Review data\logs and .env."
    }
    throw 'NexHost exited before the admin panel became available. Review the startup output above and data\logs.'
}

Start-Process "http://127.0.0.1:$Port/"
Write-Host 'NexHost admin panel opened in your browser.'
