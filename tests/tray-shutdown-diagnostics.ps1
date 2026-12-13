$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $ProjectRoot 'scripts\tray-shutdown-diagnostics.ps1')

$NodePath = (Get-Command node.exe -ErrorAction Stop).Source
$LogPath = Join-Path $env:TEMP "nexhost-tray-shutdown-$([Guid]::NewGuid().ToString('N')).jsonl"
$StartInfo = New-Object System.Diagnostics.ProcessStartInfo
$StartInfo.FileName = $NodePath
$StartInfo.Arguments = '-e "setInterval(() => {}, 1000)"'
$StartInfo.UseShellExecute = $false
$StartInfo.CreateNoWindow = $true
$Fixture = $null

try {
    $Fixture = [System.Diagnostics.Process]::Start($StartInfo)
    Start-Sleep -Milliseconds 500
    $Fixture.Refresh()
    $FixtureStart = $Fixture.StartTime.ToUniversalTime().ToString('o')

    $active = Get-NexHostControllerStatus -ProcessId $Fixture.Id -StartedAt $FixtureStart -NodePath $NodePath
    if ($active -ne 'active') { throw "Expected active, got $active." }

    $deadPid = 2147483000
    $stopped = Get-NexHostControllerStatus -ProcessId $deadPid -StartedAt ([DateTimeOffset]::UtcNow.ToString('o')) -NodePath $NodePath
    if ($stopped -ne 'stopped') { throw "Expected stopped, got $stopped." }

    $unverified = Get-NexHostControllerStatus -ProcessId $PID -StartedAt (Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o') -NodePath $NodePath
    if ($unverified -ne 'unverified') { throw "Expected unverified, got $unverified." }

    $stoppedOutcome = Resolve-NexHostShutdownResult -ControllerState $stopped
    $activeOutcome = Resolve-NexHostShutdownResult -ControllerState $active
    $unverifiedOutcome = Resolve-NexHostShutdownResult -ControllerState $unverified
    if (-not $stoppedOutcome.Succeeded -or $stoppedOutcome.Result -ne 'controller_stopped') { throw 'Stopped controller was not classified as success.' }
    if ($activeOutcome.Succeeded -or $activeOutcome.Result -ne 'controller_still_active') { throw 'Active controller was not classified as failure.' }
    if ($unverifiedOutcome.Succeeded -or $unverifiedOutcome.Result -ne 'controller_state_unverified') { throw 'Unverified controller was not classified as failure.' }

    foreach ($result in @('controller_stopped', 'controller_still_active', 'timeout')) {
        $event = [ordered]@{
            timestampUtc = [DateTimeOffset]::UtcNow.ToString('o')
            actionId = [Guid]::NewGuid().ToString('N')
            event = 'shutdown_result'
            result = $result
            controllerState = if ($result -eq 'controller_stopped') { 'stopped' } elseif ($result -eq 'controller_still_active') { 'active' } else { 'active' }
            controllerPid = if ($result -eq 'controller_still_active') { $Fixture.Id } else { $null }
            helperPid = 1234
            helperExitCode = if ($result -eq 'controller_stopped') { 0 } else { $null }
            elapsedMs = 1500
            detail = "fixture $result"
        }
        Add-NexHostShutdownEvent -Path $LogPath -Event $event
    }

    $events = @(Get-Content -LiteralPath $LogPath | ForEach-Object { ConvertFrom-Json $_ })
    $expected = @('controller_stopped', 'controller_still_active', 'timeout')
    if ($events.Count -ne $expected.Count) { throw "Expected 3 log records, got $($events.Count)." }
    for ($index = 0; $index -lt $expected.Count; $index++) {
        if ($events[$index].result -ne $expected[$index]) { throw "Unexpected result at record $index." }
        if (-not $events[$index].actionId -or -not $events[$index].timestampUtc) { throw "Missing correlation fields at record $index." }
    }

    Write-Output 'Tray shutdown diagnostics passed: stopped, active, unverified identity, and timeout records.'
} finally {
    if ($Fixture -and -not $Fixture.HasExited) {
        $Fixture.Kill()
        $Fixture.WaitForExit()
    }
    if (Test-Path -LiteralPath $LogPath) { Remove-Item -LiteralPath $LogPath -Force }
}
