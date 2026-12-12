$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ProjectFile = Join-Path $ProjectRoot 'desktop\NexHostTray\NexHostTray.csproj'
$OutputDirectory = Join-Path $ProjectRoot 'dist\nexhost-tray'
$TrayExecutable = Join-Path $OutputDirectory 'NexHostTray.exe'

$ProjectSources = @(
    Get-ChildItem -LiteralPath (Split-Path -Parent $ProjectFile) -File -Recurse |
        Where-Object { $_.Extension -in '.cs', '.csproj' -and $_.FullName -notmatch '[\\/](bin|obj)[\\/]' }
)
$LatestSource = $ProjectSources | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$NeedsBuild = -not (Test-Path -LiteralPath $TrayExecutable -PathType Leaf)
if (-not $NeedsBuild -and $LatestSource -and $LatestSource.LastWriteTime -gt (Get-Item -LiteralPath $TrayExecutable).LastWriteTime) {
    $NeedsBuild = $true
}

if ($NeedsBuild) {
    $Dotnet = Get-Command dotnet.exe -ErrorAction Stop
    & $Dotnet.Source publish $ProjectFile --configuration Release --runtime win-x64 --self-contained false --output $OutputDirectory
    if ($LASTEXITCODE -ne 0) { throw "A compilação do app da bandeja falhou (código $LASTEXITCODE)." }
}

Start-Process -FilePath $TrayExecutable -WorkingDirectory $ProjectRoot -ArgumentList ('"{0}"' -f $ProjectRoot)
