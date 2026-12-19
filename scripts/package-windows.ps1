param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('stable', 'development')]
    [string]$Channel
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ExpectedBranch = if ($Channel -eq 'stable') { 'main' } else { 'develop' }
$CurrentBranch = (& git -C $ProjectRoot branch --show-current).Trim()
if ($CurrentBranch -ne $ExpectedBranch) {
    throw "O pacote '$Channel' deve ser produzido na branch '$ExpectedBranch'; branch atual: '$CurrentBranch'."
}

Push-Location $ProjectRoot
try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Build do NexHost falhou.' }
} finally { Pop-Location }

$ReleaseRoot = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot "release\$Channel"))
$AllowedRoot = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot 'release')) + [System.IO.Path]::DirectorySeparatorChar
if (-not $ReleaseRoot.StartsWith($AllowedRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'Destino de pacote fora da pasta release.'
}
if (Test-Path -LiteralPath $ReleaseRoot) {
    $Marker = Join-Path $ReleaseRoot '.nexhost-generated-package'
    if (-not (Test-Path -LiteralPath $Marker -PathType Leaf)) {
        throw "A pasta $ReleaseRoot existe sem marcador de pacote; preservada por segurança."
    }
    Remove-Item -LiteralPath $ReleaseRoot -Recurse -Force
}

$Payload = Join-Path $ReleaseRoot 'payload'
New-Item -ItemType Directory -Path $Payload -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Payload 'runtime') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Payload 'fixtures') -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $ProjectRoot 'dist') -Destination $Payload -Recurse
Copy-Item -LiteralPath (Join-Path $ProjectRoot 'web\dist') -Destination (Join-Path $Payload 'web\dist') -Recurse
Copy-Item -LiteralPath (Join-Path $ProjectRoot 'node_modules') -Destination $Payload -Recurse
Copy-Item -LiteralPath (Join-Path $ProjectRoot 'scripts') -Destination $Payload -Recurse
Copy-Item -LiteralPath (Join-Path $ProjectRoot 'desktop\assets\nexhost.ico') -Destination (Join-Path $Payload 'nexhost.ico')
$NodePath = (Get-Command node.exe -ErrorAction Stop).Source
$NodeVersion = (& $NodePath --version).Trim().TrimStart('v')
if ([version]$NodeVersion -lt [version]'24.16.0') { throw "Node.js 24.16 ou superior é necessário; encontrado: $NodeVersion." }
Copy-Item -LiteralPath $NodePath -Destination (Join-Path $Payload 'runtime\node.exe')
Copy-Item -LiteralPath (Join-Path $ProjectRoot '.env.example') -Destination (Join-Path $Payload '.env.example')
Set-Content -LiteralPath (Join-Path $Payload 'channel.txt') -Value $Channel -NoNewline -Encoding ascii

if ($Channel -eq 'development') {
    $FixtureProject = Join-Path $ProjectRoot 'tests\fixtures\process-independence\FixtureDedicatedServer.csproj'
    & dotnet.exe build $FixtureProject --configuration Release --output (Join-Path $Payload 'fixtures')
    if ($LASTEXITCODE -ne 0) { throw 'Build dos servidores fixture falhou.' }
    Copy-Item -LiteralPath (Join-Path $Payload 'fixtures\FixtureDedicatedServer.exe') -Destination (Join-Path $Payload 'fixtures\pz-fixture-server.exe')
    Copy-Item -LiteralPath (Join-Path $Payload 'fixtures\FixtureDedicatedServer.exe') -Destination (Join-Path $Payload 'fixtures\enshrouded_server.exe')
    $DotnetPath = (Get-Command dotnet.exe -ErrorAction Stop).Source
    $DotnetRoot = Split-Path -Parent $DotnetPath
    $RuntimeLine = (& $DotnetPath --list-runtimes | Where-Object { $_ -match '^Microsoft\.NETCore\.App 9\.' } | Select-Object -Last 1)
    if (-not $RuntimeLine -or $RuntimeLine -notmatch '^Microsoft\.NETCore\.App\s+([^ ]+)\s+\[(.+)\\shared\\Microsoft\.NETCore\.App\]$') {
        throw 'O runtime .NET 9 é necessário para incluir os servidores sintéticos no pacote development.'
    }
    $RuntimeVersion = $Matches[1]
    $FixtureRuntime = Join-Path $Payload 'fixture-runtime'
    New-Item -ItemType Directory -Path (Join-Path $FixtureRuntime "host\fxr\$RuntimeVersion"), (Join-Path $FixtureRuntime "shared\Microsoft.NETCore.App\$RuntimeVersion") -Force | Out-Null
    Copy-Item -LiteralPath $DotnetPath -Destination (Join-Path $FixtureRuntime 'dotnet.exe')
    Get-ChildItem -LiteralPath (Join-Path $DotnetRoot "host\fxr\$RuntimeVersion") -Force |
        Copy-Item -Destination (Join-Path $FixtureRuntime "host\fxr\$RuntimeVersion") -Recurse -Force
    Get-ChildItem -LiteralPath (Join-Path $DotnetRoot "shared\Microsoft.NETCore.App\$RuntimeVersion") -Force |
        Copy-Item -Destination (Join-Path $FixtureRuntime "shared\Microsoft.NETCore.App\$RuntimeVersion") -Recurse -Force
}

Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install-nexhost.ps1') -Destination (Join-Path $ReleaseRoot 'Install-NexHost.ps1')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'uninstall-nexhost.ps1') -Destination (Join-Path $Payload 'scripts\uninstall-nexhost.ps1')
$InstallerCmd = @'
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-NexHost.ps1" %*
if errorlevel 1 pause
'@
Set-Content -LiteralPath (Join-Path $ReleaseRoot 'Instalar NexHost.cmd') -Value $InstallerCmd -Encoding ascii
Set-Content -LiteralPath (Join-Path $ReleaseRoot '.nexhost-generated-package') -Value "NexHost $Channel package" -Encoding ascii
$Archive = Join-Path $ReleaseRoot "NexHost-$Channel.zip"
Compress-Archive -LiteralPath @($Payload, (Join-Path $ReleaseRoot 'Install-NexHost.ps1'), (Join-Path $ReleaseRoot 'Instalar NexHost.cmd')) -DestinationPath $Archive -CompressionLevel Optimal
Write-Output "Pacote $Channel preparado em $ReleaseRoot; Node $(node.exe --version) incluído."
