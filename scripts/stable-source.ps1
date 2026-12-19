function Get-NexHostMainRevision {
    param([Parameter(Mandatory = $true)][string]$ProjectRoot)

    $branch = (& git -C $ProjectRoot branch --show-current 2>$null).Trim()
    if ($LASTEXITCODE -ne 0 -or $branch -ne 'main') {
        throw "O Abrir NexHost.cmd só pode executar a branch main. Branch atual: $(if ($branch) { $branch } else { 'desconhecida' })."
    }

    $sourcePaths = @(
        'Abrir NexHost.cmd', 'scripts', 'src', 'web', 'package.json', 'package-lock.json', 'tsconfig.json'
    )
    $changes = & git -C $ProjectRoot status --porcelain=v1 --untracked-files=all -- $sourcePaths 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Não foi possível validar o estado do código Git.' }
    if ($changes) {
        throw 'O código, os scripts ou os arquivos de build têm alterações locais. O NexHost estável só inicia com essas entradas limpas na main.'
    }

    $revision = (& git -C $ProjectRoot rev-parse HEAD 2>$null).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $revision) { throw 'Não foi possível identificar o commit da main.' }
    return $revision
}

function Get-NexHostArtifactFingerprint {
    param([Parameter(Mandatory = $true)][string]$ProjectRoot)

    $roots = @(
        @{ Name = 'dist'; Path = Join-Path $ProjectRoot 'dist' },
        @{ Name = 'web/dist'; Path = Join-Path $ProjectRoot 'web\dist' }
    )
    $entries = [System.Collections.Generic.List[string]]::new()
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root.Path -PathType Container)) { return $null }
        $files = Get-ChildItem -LiteralPath $root.Path -File -Recurse | Sort-Object FullName
        if (-not $files) { return $null }
        foreach ($file in $files) {
            $relative = $file.FullName.Substring($root.Path.Length).TrimStart('\').Replace('\', '/')
            $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
            $entries.Add("$($root.Name)/$relative|$hash")
        }
    }

    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes(($entries -join "`n"))
        return ([System.BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Get-NexHostStableBuildRecord {
    param(
        [Parameter(Mandatory = $true)][string]$ProjectRoot,
        [Parameter(Mandatory = $true)][string]$DataDirectory,
        [Parameter(Mandatory = $true)][string]$Revision
    )

    $recordPath = Join-Path $DataDirectory 'stable-build.json'
    if (-not (Test-Path -LiteralPath $recordPath -PathType Leaf)) { return $null }
    try {
        $record = Get-Content -LiteralPath $recordPath -Raw | ConvertFrom-Json
        if ($record.channel -ne 'stable' -or $record.branch -ne 'main' -or $record.commit -ne $Revision) { return $null }
        $builtAt = [DateTimeOffset]::Parse([string]$record.builtAt)
        if ($builtAt -gt [DateTimeOffset]::UtcNow.AddSeconds(2)) { return $null }
        $actualFingerprint = Get-NexHostArtifactFingerprint -ProjectRoot $ProjectRoot
        if (-not $actualFingerprint -or $record.artifactSha256 -ne $actualFingerprint) { return $null }
        return $record
    } catch {
        return $null
    }
}

function Write-NexHostStableBuildRecord {
    param(
        [Parameter(Mandatory = $true)][string]$ProjectRoot,
        [Parameter(Mandatory = $true)][string]$DataDirectory,
        [Parameter(Mandatory = $true)][string]$Revision
    )

    $fingerprint = Get-NexHostArtifactFingerprint -ProjectRoot $ProjectRoot
    if (-not $fingerprint) { throw 'O build não produziu todos os artefatos esperados.' }
    $record = [ordered]@{
        channel = 'stable'
        branch = 'main'
        commit = $Revision
        builtAt = [DateTimeOffset]::UtcNow.ToString('o')
        artifactSha256 = $fingerprint
    }
    $recordPath = Join-Path $DataDirectory 'stable-build.json'
    $temporaryPath = "$recordPath.$([guid]::NewGuid().ToString('N')).tmp"
    $json = ConvertTo-Json -InputObject $record -Depth 3
    [System.IO.File]::WriteAllText($temporaryPath, $json, [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporaryPath -Destination $recordPath -Force
    return $record
}

function Assert-NexHostStableProcess {
    param(
        [Parameter(Mandatory = $true)][string]$ProjectRoot,
        [Parameter(Mandatory = $true)][string]$DataDirectory,
        [Parameter(Mandatory = $true)][string]$Revision,
        [Parameter(Mandatory = $true)][System.Diagnostics.Process]$Process
    )

    $record = Get-NexHostStableBuildRecord -ProjectRoot $ProjectRoot -DataDirectory $DataDirectory -Revision $Revision
    if (-not $record) {
        throw 'O controlador ativo não pode ser confirmado como um build da main. Feche o NexHost pela bandeja e abra novamente pelo Abrir NexHost.cmd.'
    }
    $builtAt = [DateTimeOffset]::Parse([string]$record.builtAt).UtcDateTime
    if ($Process.StartTime.ToUniversalTime() -lt $builtAt.AddSeconds(-2)) {
        throw 'O controlador ativo iniciou antes do build estável atual. Feche o NexHost pela bandeja e abra novamente pelo Abrir NexHost.cmd.'
    }
}
