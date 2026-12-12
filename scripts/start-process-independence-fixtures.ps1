$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $projectRoot

$fixtureOutput = Join-Path $projectRoot '.test-fixtures/process-cycle'
$dataPath = Join-Path $projectRoot '.test-process-cycle-data'
$fixtureSource = Join-Path $projectRoot 'tests/fixtures/process-independence/FixtureDedicatedServer.csproj'
New-Item -ItemType Directory -Force -Path $fixtureOutput, $dataPath | Out-Null

npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build do NexHost falhou.' }
$fixtureAppHost = Join-Path $fixtureOutput 'FixtureDedicatedServer.exe'
$fixtureNames = @('pz-fixture-server.exe', 'enshrouded_server.exe')
$runningFixtures = @()
foreach ($fixtureName in $fixtureNames) {
    $fixtureExecutable = Join-Path $fixtureOutput $fixtureName
    $fixtureProcessName = [IO.Path]::GetFileNameWithoutExtension($fixtureName)
    $fixtureExecutableFullPath = [IO.Path]::GetFullPath($fixtureExecutable)
    $runningFixtures += @(Get-Process -Name $fixtureProcessName -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and [string]::Equals([IO.Path]::GetFullPath($_.Path), $fixtureExecutableFullPath, [StringComparison]::OrdinalIgnoreCase)
    })
}

if ($runningFixtures.Count -gt 0) {
    Write-Host "Fixtures ativos (PID $($runningFixtures.Id -join ', ')); preservando os executáveis e a DLL carregada, sem recompilar."
    foreach ($fixtureName in $fixtureNames) {
        if (-not (Test-Path -LiteralPath (Join-Path $fixtureOutput $fixtureName))) {
            throw "O fixture $fixtureName está ativo, mas o executável necessário não existe. Nenhum processo foi alterado."
        }
    }
} else {
    dotnet build $fixtureSource -c Release -o $fixtureOutput
    if ($LASTEXITCODE -ne 0) { throw 'Build dos servidores fixture falhou.' }
    foreach ($fixtureName in $fixtureNames) {
        Copy-Item -LiteralPath $fixtureAppHost -Destination (Join-Path $fixtureOutput $fixtureName) -Force
    }
}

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
