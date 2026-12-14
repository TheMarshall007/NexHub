function Get-NexHostControllerStatus {
    param(
        [Parameter(Mandatory = $true)]
        [int]$ProcessId,
        [Parameter(Mandatory = $true)]
        [string]$StartedAt,
        [Parameter(Mandatory = $true)]
        [string]$NodePath
    )

    if ($ProcessId -le 0 -or [string]::IsNullOrWhiteSpace($StartedAt)) { return 'unverified' }

    $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $process) { return 'stopped' }

    try {
        if (-not [string]::Equals($process.Path, $NodePath, [System.StringComparison]::OrdinalIgnoreCase)) {
            return 'unverified'
        }

        $expectedStart = [DateTimeOffset]::Parse($StartedAt).UtcDateTime
        if ([Math]::Abs(($process.StartTime.ToUniversalTime() - $expectedStart).TotalSeconds) -gt 30) {
            return 'unverified'
        }
    } catch {
        return 'unverified'
    }

    return 'active'
}

function Add-NexHostShutdownEvent {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path,
        [Parameter(Mandatory = $true)]
        [System.Collections.IDictionary]$Event
    )

    $line = ConvertTo-Json -InputObject $Event -Compress -Depth 4
    Add-Content -LiteralPath $Path -Value $line -Encoding UTF8
}

function Resolve-NexHostShutdownResult {
    param([string]$ControllerState)

    if ($ControllerState -eq 'stopped') {
        return [pscustomobject]@{ Result = 'controller_stopped'; Succeeded = $true; Detail = 'O controlador foi confirmado como encerrado.' }
    }
    if ($ControllerState -eq 'active') {
        return [pscustomobject]@{ Result = 'controller_still_active'; Succeeded = $false; Detail = 'O controlador continua ativo e foi preservado.' }
    }
    return [pscustomobject]@{ Result = 'controller_state_unverified'; Succeeded = $false; Detail = 'Nao foi possivel confirmar a identidade ou o estado do controlador; ele foi preservado.' }
}
