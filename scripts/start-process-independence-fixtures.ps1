$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $projectRoot

$fixtureOutput = Join-Path $projectRoot '.test-fixtures/process-cycle'
$dataPath = Join-Path $projectRoot '.test-process-cycle-data'
$fixtureSource = Join-Path $projectRoot 'tests/fixtures/process-independence/FixtureDedicatedServer.csproj'
New-Item -ItemType Directory -Force -Path $fixtureOutput, $dataPath | Out-Null

npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build do NexHost falhou.' }
dotnet build $fixtureSource -c Release -o $fixtureOutput
if ($LASTEXITCODE -ne 0) { throw 'Build dos servidores fixture falhou.' }
Copy-Item -LiteralPath (Join-Path $fixtureOutput 'FixtureDedicatedServer.exe') -Destination (Join-Path $fixtureOutput 'pz-fixture-server.exe') -Force
Copy-Item -LiteralPath (Join-Path $fixtureOutput 'FixtureDedicatedServer.exe') -Destination (Join-Path $fixtureOutput 'enshrouded_server.exe') -Force

$env:DATA_DIR = $dataPath
$env:ALLOWED_SERVER_ROOTS = "$fixtureOutput;$dataPath"
$env:WEB_ADMIN_PORT = '3219'
$env:HOST_MAX_SERVERS = '2'
$env:HOST_MIN_FREE_MEMORY_MB = '4096'
$env:HOST_MIN_FREE_DISK_GB = '1'
$env:PZ_FIXTURE_RCON_PASSWORD = 'nexhost-local-fixture-only'
$env:NX_FIXTURE_PZ_ROOT = Join-Path $dataPath 'saves/pz'
$env:NX_FIXTURE_ENSH_ROOT = Join-Path $dataPath 'saves/enshrouded'
$env:NX_FIXTURE_PZ_MODE = 'pz'
$env:NX_FIXTURE_ENSH_MODE = 'ensh'
Remove-Item Env:DISCORD_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:DISCORD_GUILD_ID -ErrorAction SilentlyContinue
Remove-Item Env:DISCORD_APPLICATION_ID -ErrorAction SilentlyContinue
$env:DOTENV_CONFIG_PATH = Join-Path $dataPath 'isolated.env'
if (-not (Test-Path $env:DOTENV_CONFIG_PATH)) { Set-Content -LiteralPath $env:DOTENV_CONFIG_PATH -Value '' -Encoding utf8 }

if (-not (Test-Path (Join-Path $dataPath 'web-admin-auth.json'))) {
    npm.cmd run setup
    if ($LASTEXITCODE -ne 0) { throw 'Setup do painel local falhou.' }
}
node scripts/seed-process-independence-fixtures.mjs
if ($LASTEXITCODE -ne 0) { throw 'Cadastro dos servidores de teste falhou.' }
Write-Host ''
Write-Host 'NexHost fixture: http://127.0.0.1:3219'
Write-Host 'Ctrl+C encerra apenas o NexHost; os dois processos fixture foram destacados.'
Write-Host 'Não use esta aplicação para selecionar cadastros da instalação principal.'
npm.cmd run start
