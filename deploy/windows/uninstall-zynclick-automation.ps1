$taskName = 'ZynClick Auto Deploy'
$startupTaskName = 'ZynClick Auto Deploy Startup'

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Removed scheduled task: $taskName"
} else {
    Write-Host "Scheduled task not found: $taskName"
}

if (Get-ScheduledTask -TaskName $startupTaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $startupTaskName -Confirm:$false
    Write-Host "Removed scheduled task: $startupTaskName"
} else {
    Write-Host "Scheduled task not found: $startupTaskName"
}
