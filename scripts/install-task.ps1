$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$EntryPoint = Join-Path $ProjectRoot 'dist\index.js'
$TaskName = 'ServerDock'
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    throw "A tarefa $TaskName já existe. Revise-a e remova-a explicitamente antes de substituir."
}
if (-not (Test-Path -LiteralPath $EntryPoint -PathType Leaf)) {
    throw 'Build ausente. Execute npm.cmd run build antes de criar a tarefa.'
}
$NodePath = (Get-Command node.exe -ErrorAction Stop).Source

Write-Host 'Configuração proposta para o Agendador de Tarefas:'
Write-Host "  Nome: $TaskName"
Write-Host '  Gatilho: inicialização do Windows'
Write-Host '  Conta: usuário informado abaixo, privilégios limitados'
Write-Host "  Programa: $NodePath"
Write-Host "  Argumento: $EntryPoint"
Write-Host "  Diretório: $ProjectRoot"
Write-Host '  Recuperação: até 3 tentativas, intervalo de 1 minuto'
Write-Host 'A tarefa manterá o bot em segundo plano. O computador deve permanecer ligado e conectado à internet.'
$Confirmation = Read-Host 'Para autorizar esta alteração permanente, digite CREATE SERVERDOCK TASK'
if ($Confirmation -cne 'CREATE SERVERDOCK TASK') { Write-Output 'Nenhuma tarefa foi criada.'; exit 0 }

$DefaultUser = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }
$Credential = Get-Credential -UserName $DefaultUser -Message 'Use a mesma conta Windows que acessa os arquivos do servidor de jogo. Não use uma conta administradora.'
$Action = New-ScheduledTaskAction -Execute $NodePath -Argument ('"{0}"' -f $EntryPoint) -WorkingDirectory $ProjectRoot
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 0)
$Principal = New-ScheduledTaskPrincipal -UserId $Credential.UserName -LogonType Password -RunLevel Limited
$Password = $Credential.GetNetworkCredential().Password
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Principal $Principal -Password $Password -Force | Out-Null
Write-Output "Tarefa $TaskName registrada para $($Credential.UserName)."
