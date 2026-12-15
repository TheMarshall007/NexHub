$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot

$DevelopmentEnv = Join-Path $ProjectRoot '.env.development'
if (-not (Test-Path -LiteralPath $DevelopmentEnv -PathType Leaf)) {
    $ExampleEnv = Join-Path $ProjectRoot '.env.example'
    if (-not (Test-Path -LiteralPath $ExampleEnv -PathType Leaf)) {
        throw 'O arquivo .env.example não foi encontrado para preparar a configuração development.'
    }
    $Content = [System.IO.File]::ReadAllText($ExampleEnv, [System.Text.Encoding]::UTF8)
    $Content = $Content -replace '(?m)^NEXHOST_CHANNEL=.*$', 'NEXHOST_CHANNEL=development'
    $Content = $Content -replace '(?m)^DATA_DIR=.*$', 'DATA_DIR=./data-development'
    $Content = $Content -replace '(?m)^WEB_ADMIN_PORT=.*$', 'WEB_ADMIN_PORT=3211'
    [System.IO.File]::WriteAllText($DevelopmentEnv, $Content, [System.Text.UTF8Encoding]::new($false))
    Write-Output 'Criado .env.development sem credenciais de produção. Preencha o token da aplicação Discord de teste se necessário.'
}

$DataDirectoryScript = Join-Path $PSScriptRoot 'data-directory.ps1'
. $DataDirectoryScript
$ExistingDataDir = $env:DATA_DIR
Remove-Item Env:DATA_DIR -ErrorAction SilentlyContinue
try {
    $StableDataDirectory = Get-NexHostDataDirectory -ProjectRoot $ProjectRoot
} finally {
    if ($null -ne $ExistingDataDir) { $env:DATA_DIR = $ExistingDataDir }
}
$DevelopmentDataDirectory = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot 'data-development'))
if ([string]::Equals($StableDataDirectory, $DevelopmentDataDirectory, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'O diretório data-development coincide com o diretório de dados stable; confira DATA_DIR no .env.'
}

$Dotnet = Get-Command dotnet.exe -ErrorAction SilentlyContinue
if (-not $Dotnet) { throw 'O runtime .NET 9 é necessário para executar os servidores fictícios.' }
$DotnetPath = $Dotnet.Source
$Runtime = & $DotnetPath --list-runtimes | Where-Object { $_ -match '^Microsoft\.NETCore\.App 9\.' } | Select-Object -Last 1
if (-not $Runtime) { throw 'O runtime .NET 9 é necessário para executar os servidores fictícios.' }
$env:DOTNET_ROOT = Split-Path -Parent $DotnetPath
$env:DOTNET_MULTILEVEL_LOOKUP = '0'

$FixtureExecutableNames = @('pz-fixture-server', 'enshrouded_server')
$MissingFixture = $FixtureExecutableNames | Where-Object {
    -not (Test-Path -LiteralPath (Join-Path (Join-Path $ProjectRoot 'fixtures') "$_.exe") -PathType Leaf)
}
if ($MissingFixture) {
    $ActiveFixtures = Get-Process -Name $FixtureExecutableNames -ErrorAction SilentlyContinue
    if ($ActiveFixtures) {
        throw 'Um fixture está aberto e faltam arquivos de teste. Encerre os fixtures pelo NexHost antes de reconstruí-los.'
    }
    $FixtureOutput = Join-Path $ProjectRoot 'fixtures'
    New-Item -ItemType Directory -Path $FixtureOutput -Force | Out-Null
    $FixtureProject = Join-Path $ProjectRoot 'tests\fixtures\process-independence\FixtureDedicatedServer.csproj'
    & $DotnetPath build $FixtureProject --configuration Release --output $FixtureOutput
    if ($LASTEXITCODE -ne 0) { throw 'Não foi possível compilar os servidores fictícios.' }
    $BuiltExecutable = Join-Path $FixtureOutput 'FixtureDedicatedServer.exe'
    Copy-Item -LiteralPath $BuiltExecutable -Destination (Join-Path $FixtureOutput 'pz-fixture-server.exe') -Force
    Copy-Item -LiteralPath $BuiltExecutable -Destination (Join-Path $FixtureOutput 'enshrouded_server.exe') -Force
}

$env:NEXHOST_CHANNEL = 'development'
$env:DOTENV_CONFIG_PATH = $DevelopmentEnv
$env:DATA_DIR = $DevelopmentDataDirectory
$env:WEB_ADMIN_PORT = '3211'
$env:DISCORD_STATUS_CHANNEL_ID = ''
$FixtureData = Join-Path $DevelopmentDataDirectory 'dev-fixtures'
$env:NEXHOST_FIXTURE_RCON_PASSWORD = 'nexhost-local-fixture-only'
$env:NEXHOST_FIXTURE_PZ_ROOT = Join-Path $FixtureData 'pz\logs'
$env:NEXHOST_FIXTURE_PZ_MODE = 'pz'
$env:NEXHOST_FIXTURE_ENSH_ROOT = Join-Path $FixtureData 'ensh\logs'
$env:NEXHOST_FIXTURE_ENSH_MODE = 'ensh'

Write-Output 'Iniciando NexHost Development isolado em http://127.0.0.1:3211.'
& (Join-Path $PSScriptRoot 'start-tray.ps1')
