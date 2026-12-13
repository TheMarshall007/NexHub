function Get-NexHostDataDirectory {
    param([Parameter(Mandatory = $true)][string]$ProjectRoot)

    $ProjectRoot = [System.IO.Path]::GetFullPath($ProjectRoot)
    $configuredPath = [Environment]::GetEnvironmentVariable('DATA_DIR')
    if ([string]::IsNullOrWhiteSpace($configuredPath)) {
        $envFile = Join-Path $ProjectRoot '.env'
        if (Test-Path -LiteralPath $envFile -PathType Leaf) {
            foreach ($line in [System.IO.File]::ReadLines($envFile)) {
                if ($line -match '^\s*DATA_DIR\s*=(.*)$') {
                    $configuredPath = $Matches[1].Trim()
                    if ($configuredPath.Length -ge 2 -and
                        (($configuredPath.StartsWith('"') -and $configuredPath.EndsWith('"')) -or
                            ($configuredPath.StartsWith("'") -and $configuredPath.EndsWith("'")))) {
                        $configuredPath = $configuredPath.Substring(1, $configuredPath.Length - 2)
                    }
                    else {
                        $configuredPath = ($configuredPath -split '\s+#', 2)[0].Trim()
                    }
                    break
                }
            }
        }
    }

    if ([string]::IsNullOrWhiteSpace($configuredPath)) {
        return [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot 'data'))
    }
    if ([System.IO.Path]::IsPathRooted($configuredPath)) {
        return [System.IO.Path]::GetFullPath($configuredPath)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot $configuredPath))
}
