param([switch]$Watch)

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

$InheritedConfigKeys = @(
    'NEXHOST_CHANNEL', 'DOTENV_CONFIG_PATH', 'DISCORD_TOKEN', 'DISCORD_GUILD_ID', 'DISCORD_APPLICATION_ID',
    'DISCORD_STATUS_CHANNEL_ID', 'DISCORD_ADMIN_USER_IDS', 'DISCORD_ADMIN_ROLE_IDS', 'DISCORD_VIEWER_ROLE_IDS',
    'DISCORD_PLAYER_ROLE_IDS', 'DISCORD_MANAGER_ROLE_IDS', 'LOG_LEVEL', 'DATA_DIR', 'ALLOWED_SERVER_ROOTS',
    'HOST_MIN_FREE_MEMORY_MB', 'HOST_MAX_SERVERS', 'HOST_MIN_FREE_DISK_GB', 'PANEL_UPDATE_SECONDS',
    'WEB_ADMIN_ENABLED', 'WEB_ADMIN_PORT', 'SERVERDOCK_WEB_DEV_MODE', 'NEXHOST_WEB_API_TARGET',
    'PZ_NOVO_MUNDO_RCON_PASSWORD', 'NEXHOST_FIXTURE_RCON_PASSWORD', 'NEXHOST_FIXTURE_PZ_ROOT',
    'NEXHOST_FIXTURE_PZ_MODE', 'NEXHOST_FIXTURE_ENSH_ROOT', 'NEXHOST_FIXTURE_ENSH_MODE'
)
foreach ($Key in $InheritedConfigKeys) { Remove-Item -LiteralPath "Env:$Key" -ErrorAction SilentlyContinue }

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

if ($Watch) {
    foreach ($Port in @(3211, 5173)) {
        $Probe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
        try { $Probe.Start() }
        catch { throw "A porta $Port já está ocupada. Feche o NexHost Development que estiver rodando antes de iniciar o modo auto refresh." }
        finally { $Probe.Stop() }
    }

    $env:SERVERDOCK_WEB_DEV_MODE = '1'
    $env:NEXHOST_WEB_API_TARGET = 'http://127.0.0.1:3211'
    Write-Output 'Compilando NexHost Development antes de iniciar o modo auto refresh...'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'A compilação inicial do NexHost Development falhou.' }
    Write-Output 'Modo auto refresh ativo: Vite atualiza a interface e TypeScript reinicia a API quando o código muda.'
    Write-Output 'Painel: http://127.0.0.1:5173. Use Ctrl+C nesta janela para parar o ambiente de desenvolvimento.'
    & npm.cmd run dev:watch
    if ($LASTEXITCODE -ne 0) { throw 'O modo auto refresh do NexHost Development foi encerrado com erro.' }
} else {
    Write-Output 'Iniciando NexHost Development isolado em http://127.0.0.1:3211.'
    & (Join-Path $PSScriptRoot 'start-tray.ps1')
}
