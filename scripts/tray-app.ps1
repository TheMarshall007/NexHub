param([Parameter(Mandatory = $true)][string]$ProjectRoot, [switch]$Background)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$channelName = if ($env:NEXHOST_CHANNEL -eq 'development') { 'development' } else { 'stable' }
$script:ProductName = if ($channelName -eq 'development') { 'NexHost - Desenv' } else { 'NexHost' }
$mutex = New-Object -TypeName System.Threading.Mutex -ArgumentList $false, "Local\NexHostTray-$channelName"
if (-not $mutex.WaitOne(0, $false)) { exit 0 }

$script:ProjectRoot = [System.IO.Path]::GetFullPath($ProjectRoot)
$dataDirectoryScript = Join-Path $PSScriptRoot 'data-directory.ps1'
. $dataDirectoryScript
$script:DataDirectory = Get-NexHostDataDirectory -ProjectRoot $script:ProjectRoot
$logOrganizer = Join-Path $PSScriptRoot 'organize-logs.ps1'
& $logOrganizer -ProjectRoot $script:ProjectRoot -DataDirectory $script:DataDirectory
$script:ActionProcess = $null
$script:ActionName = ''
$script:ActionStartedAt = $null
$script:StopActionTimeoutSeconds = 30
$script:ActionId = ''
$script:ActionControllerPid = $null
$script:ActionControllerStartedAt = ''
$script:ActionFailureDetail = ''
$script:ActionErrorLog = ''
$script:ActionOutputLog = ''
$script:PidPath = Join-Path $script:DataDirectory 'serverdock.pid'
$script:ShutdownLogPath = Join-Path $script:DataDirectory 'logs\nexhost\tray\shutdown.jsonl'
$BundledNode = Join-Path $script:ProjectRoot 'runtime\node.exe'
if (Test-Path -LiteralPath $BundledNode -PathType Leaf) {
    $script:NodePath = $BundledNode
} else {
    $script:NodePath = (Get-Command node.exe -ErrorAction Stop).Source
}
$diagnosticsPath = Join-Path $PSScriptRoot 'tray-shutdown-diagnostics.ps1'
. $diagnosticsPath
$script:PowerShellPath = (Get-Command powershell.exe -ErrorAction Stop).Source
$script:Form = New-Object System.Windows.Forms.Form
$script:Form.ShowInTaskbar = $false
$script:Form.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
$script:Form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow
$script:Form.Opacity = 0
$script:Form.Size = New-Object System.Drawing.Size(1, 1)
$script:Form.Text = "$($script:ProductName) tray host"

$script:TrayIconPath = Join-Path $script:ProjectRoot 'nexhost.ico'
if (-not (Test-Path -LiteralPath $script:TrayIconPath -PathType Leaf)) {
    $script:TrayIconPath = Join-Path $script:ProjectRoot 'desktop\assets\nexhost.ico'
}
$script:TrayIcon = [System.Drawing.SystemIcons]::Application
$script:OwnsTrayIcon = $false
if (Test-Path -LiteralPath $script:TrayIconPath -PathType Leaf) {
    try {
        $script:TrayIcon = [System.Drawing.Icon]::new($script:TrayIconPath)
        $script:OwnsTrayIcon = $true
    } catch {
        $script:TrayIcon = [System.Drawing.SystemIcons]::Application
    }
}
$script:Icon = New-Object System.Windows.Forms.NotifyIcon
$script:Icon.Icon = $script:TrayIcon
$script:Icon.Text = "$($script:ProductName): verificando estado"
$script:Icon.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$script:StatusItem = $menu.Items.Add("$($script:ProductName): verificando...")
$script:StatusItem.Enabled = $false
$menu.Items.Add('-') | Out-Null
$openLabel = if ($channelName -eq 'development') { 'Abrir painel web - Desenv' } else { 'Abrir painel web' }
$startupLabel = if ($channelName -eq 'development') { 'Iniciar NexHost - Desenv com o Windows' } else { 'Iniciar com o Windows' }
$openItem = $menu.Items.Add($openLabel)
$startupItem = $menu.Items.Add($startupLabel)
$startupItem.CheckOnClick = $true
$startupRunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$startupValue = "NexHost-$channelName"
try { $startupItem.Checked = $null -ne (Get-ItemProperty -Path $startupRunKey -Name $startupValue -ErrorAction Stop) }
catch { $startupItem.Checked = $false }
$script:StartupUpdating = $false
$startupItem.Add_CheckedChanged({
    if ($script:StartupUpdating) { return }
    try {
        if ($startupItem.Checked) {
            $startTrayScript = Join-Path $script:ProjectRoot 'scripts\start-tray.ps1'
            $startupCommand = '"{0}" -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "{1}" -Background' -f $script:PowerShellPath, $startTrayScript
            New-Item -Path $startupRunKey -Force | Out-Null
            Set-ItemProperty -Path $startupRunKey -Name $startupValue -Value $startupCommand
        } else {
            Remove-ItemProperty -Path $startupRunKey -Name $startupValue -ErrorAction SilentlyContinue
        }
    } catch {
        $script:StartupUpdating = $true
        $startupItem.Checked = -not $startupItem.Checked
        $script:StartupUpdating = $false
        [System.Windows.Forms.MessageBox]::Show('O Windows não permitiu alterar a inicialização: ' + $_.Exception.Message, $script:ProductName, 'OK', 'Error') | Out-Null
    }
})
$stopItem = $menu.Items.Add("Desligar $($script:ProductName)...")
$menu.Items.Add('-') | Out-Null
$exitItem = $menu.Items.Add("Sair da bandeja ($($script:ProductName) continua ativo)")
$script:Icon.ContextMenuStrip = $menu
$script:Icon.Add_DoubleClick({ Start-NexHostAction -Name 'abrir o painel' -ScriptName 'open-nexhost.ps1' })

function Get-ActionControllerState {
    if (Test-Path -LiteralPath $script:PidPath) {
        try {
            $currentRecord = Get-Content -LiteralPath $script:PidPath -Raw | ConvertFrom-Json
            $currentPid = [int]$currentRecord.pid
            $currentStartedAt = [string]$currentRecord.startedAt
            if ($currentPid -gt 0 -and ($null -eq $script:ActionControllerPid -or $currentPid -ne $script:ActionControllerPid)) {
                $script:ActionControllerPid = $currentPid
                $script:ActionControllerStartedAt = $currentStartedAt
                return Get-NexHostControllerStatus -ProcessId $currentPid -StartedAt $currentStartedAt -NodePath $script:NodePath
            }
        } catch { return 'unverified' }
    }

    if ($null -eq $script:ActionControllerPid) {
        if (-not (Test-Path -LiteralPath $script:PidPath)) { return 'stopped' }
        return 'unverified'
    }

    Get-NexHostControllerStatus -ProcessId $script:ActionControllerPid -StartedAt $script:ActionControllerStartedAt -NodePath $script:NodePath
}

function Write-ShutdownEvent {
    param([string]$EventName, [string]$Result, [string]$ControllerState, [string]$Detail = '', [Nullable[int]]$HelperExitCode = $null)

    $helperPid = if ($script:ActionProcess) { $script:ActionProcess.Id } else { $null }
    $elapsedMs = if ($script:ActionStartedAt) { [Math]::Round(((Get-Date) - $script:ActionStartedAt).TotalMilliseconds) } else { $null }
    $event = [ordered]@{
        timestampUtc = (Get-Date).ToUniversalTime().ToString('o')
        actionId = $script:ActionId
        event = $EventName
        result = $Result
        controllerState = $ControllerState
        controllerPid = $script:ActionControllerPid
        helperPid = $helperPid
        helperExitCode = $HelperExitCode
        elapsedMs = $elapsedMs
        detail = $Detail
    }

    try {
        Add-NexHostShutdownEvent -Path $script:ShutdownLogPath -Event $event
    } catch {
        $message = "Could not append tray shutdown event to $($script:ShutdownLogPath): $($_.Exception.Message)"
        if ($script:ActionErrorLog) { Add-Content -LiteralPath $script:ActionErrorLog -Value $message -Encoding UTF8 -ErrorAction SilentlyContinue }
    }
}

function Start-NexHostAction {
    param([string]$Name, [string]$ScriptName, [switch]$ConfirmedStop)
    if ($script:ActionProcess -and -not $script:ActionProcess.HasExited) {
        [System.Windows.Forms.MessageBox]::Show('Aguarde a operacao atual terminar.', $script:ProductName, 'OK', 'Information') | Out-Null
        return
    }

    $script:ActionName = $Name
    $script:ActionStartedAt = Get-Date
    $script:ActionId = [Guid]::NewGuid().ToString('N')
    $script:ActionControllerPid = $null
    $script:ActionControllerStartedAt = ''
    $script:ActionFailureDetail = ''
    $logDir = Join-Path $script:DataDirectory 'logs\nexhost\tray'
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $script:ActionOutputLog = Join-Path $logDir "tray-action-$stamp.stdout.log"
    $script:ActionErrorLog = Join-Path $logDir "tray-action-$stamp.stderr.log"
    if ($ScriptName -eq 'stop.ps1') {
        try {
            $controllerRecord = Get-Content -LiteralPath $script:PidPath -Raw | ConvertFrom-Json
            $script:ActionControllerPid = [int]$controllerRecord.pid
            $script:ActionControllerStartedAt = [string]$controllerRecord.startedAt
        } catch { }

        $controllerState = Get-ActionControllerState
        Write-ShutdownEvent -EventName 'shutdown_requested' -Result 'pending' -ControllerState $controllerState -Detail 'Solicitacao de desligamento acionada pelo menu da bandeja.'
    }
    $actionScript = Join-Path $script:ProjectRoot 'scripts\tray-action.ps1'
    $args = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Action "{1}"' -f $actionScript, $ScriptName
    if ($ConfirmedStop) { $args += ' -ConfirmedStop' }
    $script:StatusItem.Text = "$($script:ProductName): $Name..."
    $script:Icon.Text = "$($script:ProductName): $Name"
    try {
        $script:ActionProcess = Start-Process -FilePath $script:PowerShellPath -ArgumentList $args -WorkingDirectory $script:ProjectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $script:ActionOutputLog -RedirectStandardError $script:ActionErrorLog
    } catch {
        if ($ScriptName -eq 'stop.ps1') {
            $controllerState = Get-ActionControllerState
            $result = if ($controllerState -eq 'stopped') { 'controller_stopped' } elseif ($controllerState -eq 'active') { 'controller_still_active' } else { 'controller_state_unverified' }
            $detail = "Nao foi possivel iniciar o auxiliar de desligamento: $($_.Exception.Message)"
            Write-ShutdownEvent -EventName 'shutdown_result' -Result $result -ControllerState $controllerState -Detail $detail
            $script:ActionStartedAt = $null
            $script:ActionName = ''
            [System.Windows.Forms.MessageBox]::Show("$detail`r`nConsulte $script:ShutdownLogPath.", $script:ProductName, 'OK', 'Error') | Out-Null
            return
        }
        throw
    }
}

$openItem.Add_Click({ Start-NexHostAction -Name 'abrir o painel' -ScriptName 'open-nexhost.ps1' })
$stopItem.Add_Click({
    $answer = [System.Windows.Forms.MessageBox]::Show("Isso encerra somente o controlador $($script:ProductName). Os servidores de jogos permanecerao ativos. Deseja continuar?", "Desligar $($script:ProductName)", 'YesNo', 'Warning')
    if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) {
        Start-NexHostAction -Name 'desligar o controlador' -ScriptName 'stop.ps1' -ConfirmedStop
    }
})
$exitItem.Add_Click({
    if ($script:ActionProcess -and -not $script:ActionProcess.HasExited -and $script:ActionName -eq 'desligar o controlador') {
        [System.Windows.Forms.MessageBox]::Show('A solicitação de desligamento está em andamento. Aguarde a confirmação antes de sair da bandeja.', $script:ProductName, 'OK', 'Information') | Out-Null
        return
    }
    $script:Form.Close()
})
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.Add_Tick({
    if ($script:ActionProcess) {
        if (-not $script:ActionProcess.HasExited) {
            $stopActionExpired = $script:ActionName -eq 'desligar o controlador' -and
                $script:ActionStartedAt -and
                ((Get-Date) - $script:ActionStartedAt).TotalSeconds -ge $script:StopActionTimeoutSeconds
            if (-not $stopActionExpired) { return }

            # stop.ps1 waits no more than 15 seconds. If its helper gets stuck,
            # stop only that PowerShell helper and reconcile the controller PID.
            try {
                $script:ActionProcess.Kill()
                $script:ActionProcess.WaitForExit(2000) | Out-Null
            } catch { }
            if (-not $script:ActionProcess.HasExited) {
                Stop-Process -Id $script:ActionProcess.Id -Force -ErrorAction SilentlyContinue
            }

            $controllerState = Get-ActionControllerState
            $timeoutMessage = if ($controllerState -eq 'stopped') {
                'O auxiliar excedeu 30 segundos, mas o controlador foi confirmado como encerrado.'
            } elseif ($controllerState -eq 'active') {
                'O auxiliar excedeu 30 segundos; o controlador continua ativo e foi preservado.'
            } else {
                'O auxiliar excedeu 30 segundos e nao foi possivel confirmar o estado do controlador; ele foi preservado.'
            }
            Write-ShutdownEvent -EventName 'shutdown_result' -Result 'timeout' -ControllerState $controllerState -Detail $timeoutMessage
            if ($controllerState -eq 'stopped') {
                Remove-Item -LiteralPath $script:PidPath -Force -ErrorAction SilentlyContinue
            }
            $script:ActionProcess = $null
            $script:ActionStartedAt = $null
            $script:ActionName = ''
            $script:ActionFailureDetail = $timeoutMessage
            [System.Windows.Forms.MessageBox]::Show(
                "$timeoutMessage`r`nConsulte $script:ShutdownLogPath para ver o evento detalhado.",
                $script:ProductName,
                'OK',
                $(if ($controllerState -eq 'stopped') { 'Warning' } else { 'Error' })
            ) | Out-Null
            if ($controllerState -eq 'stopped') { $script:Form.Close(); return }
            return
        }
        if (-not $script:ActionProcess) { return }
        if (-not $script:ActionProcess.HasExited) { return }
        $script:ActionProcess.WaitForExit()
        $exitCode = $script:ActionProcess.ExitCode
        $output = if (Test-Path -LiteralPath $script:ActionOutputLog) { Get-Content -LiteralPath $script:ActionOutputLog -Raw } else { '' }
        $errors = if (Test-Path -LiteralPath $script:ActionErrorLog) { Get-Content -LiteralPath $script:ActionErrorLog -Raw } else { '' }
        $actionSucceeded = $exitCode -eq 0
        if ($script:ActionName -eq 'desligar o controlador') {
            $controllerState = Get-ActionControllerState
            $outcome = Resolve-NexHostShutdownResult -ControllerState $controllerState
            $actionSucceeded = $outcome.Succeeded
            $script:ActionFailureDetail = if ($actionSucceeded) { '' } else { "$($outcome.Detail) Consulte $script:ShutdownLogPath." }
            Write-ShutdownEvent -EventName 'shutdown_result' -Result $outcome.Result -ControllerState $controllerState -Detail $outcome.Detail -HelperExitCode $exitCode
            if ($controllerState -eq 'stopped') { Remove-Item -LiteralPath $script:PidPath -Force -ErrorAction SilentlyContinue }
        }
        $script:ActionProcess = $null
        $script:ActionStartedAt = $null
        if (-not $actionSucceeded -and $script:ActionName -eq 'abrir o painel' -and $output -match 'NexHost admin panel opened in your browser\.') {
            # open-nexhost.ps1 writes this only after the local HTTP panel responds.
            $actionSucceeded = $true
        }
        if (-not $actionSucceeded) {
            $detail = if ($script:ActionFailureDetail) { $script:ActionFailureDetail } else { ($errors + "`r`n" + $output).Trim() }
            if ($detail.Length -gt 1800) { $detail = $detail.Substring($detail.Length - 1800) }
            [System.Windows.Forms.MessageBox]::Show("Falha ao $($script:ActionName). Consulte $script:ActionErrorLog.`r`n$detail", $script:ProductName, 'OK', 'Error') | Out-Null
        } elseif ($script:ActionName -eq 'desligar o controlador') {
            $script:Form.Close()
            return
        }
    }

    $running = $false
    if (Test-Path -LiteralPath $script:PidPath) {
        try {
            $record = Get-Content -LiteralPath $script:PidPath -Raw | ConvertFrom-Json
            Get-Process -Id ([int]$record.pid) -ErrorAction Stop | Out-Null
            $running = $true
        } catch { $running = $false }
    }
    $label = if ($running) { "$($script:ProductName): controlador ativo" } else { "$($script:ProductName): controlador parado" }
    $script:StatusItem.Text = $label
    $script:Icon.Text = $label
})
$script:Form.Add_Shown({
    $script:Form.Hide()
    $timer.Start()
    if ($Background) {
        Start-NexHostAction -Name 'iniciar o controlador' -ScriptName 'start.ps1'
    } else {
        Start-NexHostAction -Name 'abrir o painel' -ScriptName 'open-nexhost.ps1'
    }
})
$script:Form.Add_FormClosed({
    $timer.Stop()
    $script:Icon.Visible = $false
    $script:Icon.Dispose()
    if ($script:OwnsTrayIcon) { $script:TrayIcon.Dispose() }
    $menu.Dispose()
    $timer.Dispose()
    $mutex.ReleaseMutex()
    $mutex.Dispose()
})
[System.Windows.Forms.Application]::Run($script:Form)
