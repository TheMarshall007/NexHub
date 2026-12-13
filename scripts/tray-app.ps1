param([Parameter(Mandatory = $true)][string]$ProjectRoot)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$mutex = New-Object -TypeName System.Threading.Mutex -ArgumentList $false, 'Local\NexHostTray'
if (-not $mutex.WaitOne(0, $false)) { exit 0 }

$script:ProjectRoot = [System.IO.Path]::GetFullPath($ProjectRoot)
$script:ActionProcess = $null
$script:ActionName = ''
$script:ActionStartedAt = $null
$script:StopActionTimeoutSeconds = 30
$script:ActionErrorLog = ''
$script:ActionOutputLog = ''
$script:PidPath = Join-Path $script:ProjectRoot 'data\serverdock.pid'
$script:PowerShellPath = (Get-Command powershell.exe -ErrorAction Stop).Source
$script:Form = New-Object System.Windows.Forms.Form
$script:Form.ShowInTaskbar = $false
$script:Form.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
$script:Form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow
$script:Form.Opacity = 0
$script:Form.Size = New-Object System.Drawing.Size(1, 1)
$script:Form.Text = 'NexHost tray host'

$script:Icon = New-Object System.Windows.Forms.NotifyIcon
$script:Icon.Icon = [System.Drawing.SystemIcons]::Application
$script:Icon.Text = 'NexHost: verificando estado'
$script:Icon.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$script:StatusItem = $menu.Items.Add('NexHost: verificando...')
$script:StatusItem.Enabled = $false
$menu.Items.Add('-') | Out-Null
$openItem = $menu.Items.Add('Abrir painel web')
$stopItem = $menu.Items.Add('Desligar NexHost...')
$menu.Items.Add('-') | Out-Null
$exitItem = $menu.Items.Add('Sair da bandeja (NexHost continua ativo)')
$script:Icon.ContextMenuStrip = $menu
$script:Icon.Add_DoubleClick({ Start-NexHostAction -Name 'abrir o painel' -ScriptName 'open-nexhost.ps1' })

function Start-NexHostAction {
    param([string]$Name, [string]$ScriptName, [switch]$ConfirmedStop)
    if ($script:ActionProcess -and -not $script:ActionProcess.HasExited) {
        [System.Windows.Forms.MessageBox]::Show('Aguarde a operacao atual terminar.', 'NexHost', 'OK', 'Information') | Out-Null
        return
    }

    $script:ActionName = $Name
    $script:ActionStartedAt = Get-Date
    $logDir = Join-Path $script:ProjectRoot 'data\logs'
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $script:ActionOutputLog = Join-Path $logDir "tray-$stamp.stdout.log"
    $script:ActionErrorLog = Join-Path $logDir "tray-$stamp.stderr.log"
    $actionScript = Join-Path $script:ProjectRoot 'scripts\tray-action.ps1'
    $args = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Action "{1}"' -f $actionScript, $ScriptName
    if ($ConfirmedStop) { $args += ' -ConfirmedStop' }
    $script:StatusItem.Text = "NexHost: $Name..."
    $script:Icon.Text = "NexHost: $Name"
    $script:ActionProcess = Start-Process -FilePath $script:PowerShellPath -ArgumentList $args -WorkingDirectory $script:ProjectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $script:ActionOutputLog -RedirectStandardError $script:ActionErrorLog
}

$openItem.Add_Click({ Start-NexHostAction -Name 'abrir o painel' -ScriptName 'open-nexhost.ps1' })
$stopItem.Add_Click({
    $answer = [System.Windows.Forms.MessageBox]::Show("Isso encerra somente o controlador NexHost. Os servidores de jogos permanecerao ativos. Deseja continuar?", 'Desligar NexHost', 'YesNo', 'Warning')
    if ($answer -eq [System.Windows.Forms.DialogResult]::Yes) {
        Start-NexHostAction -Name 'desligar o controlador' -ScriptName 'stop.ps1' -ConfirmedStop
    }
})
$exitItem.Add_Click({
    if ($script:ActionProcess -and -not $script:ActionProcess.HasExited -and $script:ActionName -eq 'desligar o controlador') {
        [System.Windows.Forms.MessageBox]::Show('A solicitação de desligamento está em andamento. Aguarde a confirmação antes de sair da bandeja.', 'NexHost', 'OK', 'Information') | Out-Null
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

            $controllerRunning = $false
            if (Test-Path -LiteralPath $script:PidPath) {
                try {
                    $record = Get-Content -LiteralPath $script:PidPath -Raw | ConvertFrom-Json
                    Get-Process -Id ([int]$record.pid) -ErrorAction Stop | Out-Null
                    $controllerRunning = $true
                } catch { $controllerRunning = $false }
            }

            if (-not $controllerRunning) {
                Remove-Item -LiteralPath $script:PidPath -Force -ErrorAction SilentlyContinue
                $script:ActionProcess = $null
                $script:ActionStartedAt = $null
                $script:Form.Close()
                return
            }

            $script:ActionProcess = $null
            $script:ActionStartedAt = $null
            $script:ActionName = ''
            [System.Windows.Forms.MessageBox]::Show(
                'A confirmacao do desligamento excedeu 30 segundos. O controlador ainda aparece ativo; ele foi preservado. Consulte data\logs e tente novamente.',
                'NexHost',
                'OK',
                'Error'
            ) | Out-Null
        }
        if (-not $script:ActionProcess) { return }
        if (-not $script:ActionProcess.HasExited) { return }
        $script:ActionProcess.WaitForExit()
        $exitCode = $script:ActionProcess.ExitCode
        $output = if (Test-Path -LiteralPath $script:ActionOutputLog) { Get-Content -LiteralPath $script:ActionOutputLog -Raw } else { '' }
        $errors = if (Test-Path -LiteralPath $script:ActionErrorLog) { Get-Content -LiteralPath $script:ActionErrorLog -Raw } else { '' }
        $script:ActionProcess = $null
        $script:ActionStartedAt = $null
        $actionSucceeded = $exitCode -eq 0
        if ($script:ActionName -eq 'desligar o controlador') {
            $controllerStopped = -not (Test-Path -LiteralPath $script:PidPath)
            if (-not $controllerStopped) {
                try {
                    $record = Get-Content -LiteralPath $script:PidPath -Raw | ConvertFrom-Json
                    $controllerPid = [int]$record.pid
                    if ($controllerPid -gt 0) {
                        $controllerStopped = -not (Get-Process -Id $controllerPid -ErrorAction SilentlyContinue)
                    }
                } catch { $controllerStopped = $false }
            }
            if ($controllerStopped) {
                $actionSucceeded = $true
                Remove-Item -LiteralPath $script:PidPath -Force -ErrorAction SilentlyContinue
            }
        }
        if (-not $actionSucceeded -and $script:ActionName -eq 'abrir o painel' -and $output -match 'NexHost admin panel opened in your browser\.') {
            # open-nexhost.ps1 writes this only after the local HTTP panel responds.
            $actionSucceeded = $true
        }
        if (-not $actionSucceeded) {
            $detail = ($errors + "`r`n" + $output).Trim()
            if ($detail.Length -gt 1800) { $detail = $detail.Substring($detail.Length - 1800) }
            [System.Windows.Forms.MessageBox]::Show("Falha ao $($script:ActionName). Consulte data\logs.`r`n$detail", 'NexHost', 'OK', 'Error') | Out-Null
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
    $label = if ($running) { 'NexHost: controlador ativo' } else { 'NexHost: controlador parado' }
    $script:StatusItem.Text = $label
    $script:Icon.Text = $label
})
$script:Form.Add_Shown({
    $script:Form.Hide()
    $timer.Start()
    Start-NexHostAction -Name 'abrir o painel' -ScriptName 'open-nexhost.ps1'
})
$script:Form.Add_FormClosed({
    $timer.Stop()
    $script:Icon.Visible = $false
    $script:Icon.Dispose()
    $menu.Dispose()
    $timer.Dispose()
    $mutex.ReleaseMutex()
    $mutex.Dispose()
})
[System.Windows.Forms.Application]::Run($script:Form)
