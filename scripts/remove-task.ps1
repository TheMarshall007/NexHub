$ErrorActionPreference = 'Stop'
$TaskName = 'ServerDock'
$Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $Task) { Write-Output "A tarefa $TaskName não está registrada."; exit 0 }
Write-Host "Tarefa: $TaskName"
Write-Host "Conta: $($Task.Principal.UserId)"
$Confirmation = Read-Host 'Para autorizar a remoção desta tarefa, digite REMOVE SERVERDOCK TASK'
if ($Confirmation -cne 'REMOVE SERVERDOCK TASK') { Write-Output 'Nenhuma alteração foi feita.'; exit 0 }
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Output "Tarefa $TaskName removida."
