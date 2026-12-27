param(
    [int]$LoopSeconds = 60
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$monitorScript = Join-Path $PSScriptRoot 'zynclick-auto.ps1'
$tlsScript = Join-Path $PSScriptRoot 'setup-local-tls.ps1'
$taskName = 'ZynClick Auto Deploy'
$startupTaskName = 'ZynClick Auto Deploy Startup'
$runEntryName = 'ZynClick Auto Deploy'
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$dockerDesktopPath = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'

if (-not (Test-Path $monitorScript)) {
    throw "Monitor script not found: $monitorScript"
}

if (Test-Path $tlsScript) {
    & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $tlsScript | Out-Null
}

if (Test-Path $dockerDesktopPath) {
    $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    New-Item -Path $runKey -Force | Out-Null
    New-ItemProperty -Path $runKey -Name 'Docker Desktop' -Value "`"$dockerDesktopPath`"" -PropertyType String -Force | Out-Null
}

try {
    $dockerService = Get-Service -Name 'com.docker.service' -ErrorAction SilentlyContinue
    if ($dockerService) {
        Set-Service -Name 'com.docker.service' -StartupType Automatic
        if ($dockerService.Status -ne 'Running') {
            Start-Service -Name 'com.docker.service'
        }
    }
} catch {
    Write-Warning "Docker service startup hardening skipped: $($_.Exception.Message)"
}

try {
    $cloudflaredService = Get-Service -Name 'Cloudflared' -ErrorAction SilentlyContinue
    if ($cloudflaredService) {
        Set-Service -Name 'Cloudflared' -StartupType Automatic
        if ($cloudflaredService.Status -ne 'Running') {
            Start-Service -Name 'Cloudflared'
        }
    }
} catch {
    Write-Warning "Cloudflared service hardening skipped: $($_.Exception.Message)"
}

$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$monitorCommand = "powershell.exe -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$monitorScript`" -LoopSeconds $LoopSeconds"
New-Item -Path $runKey -Force | Out-Null
New-ItemProperty -Path $runKey -Name $runEntryName -Value $monitorCommand -PropertyType String -Force | Out-Null

$action = New-ScheduledTaskAction `
    -Execute 'powershell.exe' `
    -Argument "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$monitorScript`" -LoopSeconds $LoopSeconds"
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$startupTrigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Days 3650) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Highest

try {
    Register-ScheduledTask `
        -TaskName $taskName `
        -Action $action `
        -Trigger $logonTrigger `
        -Settings $settings `
        -Principal $principal `
        -Description 'Keeps ZynClick Docker deployment running, rebuilds on repo changes, and syncs local domain hosts.' `
        -Force | Out-Null
    Register-ScheduledTask `
        -TaskName $startupTaskName `
        -Action $action `
        -Trigger $startupTrigger `
        -Settings $settings `
        -User 'SYSTEM' `
        -RunLevel Highest `
        -Description 'Starts the ZynClick automation monitor at Windows startup before user interaction.' `
        -Force | Out-Null
    Start-ScheduledTask -TaskName $taskName
    Start-ScheduledTask -TaskName $startupTaskName
    Write-Host "Installed scheduled task: $taskName"
    Write-Host "Installed scheduled task: $startupTaskName"
} catch {
    Write-Warning "Scheduled task install skipped: $($_.Exception.Message)"
    Start-Process -FilePath 'powershell.exe' -ArgumentList "-NoLogo","-NoProfile","-WindowStyle","Hidden","-ExecutionPolicy","Bypass","-File",$monitorScript,"-LoopSeconds",$LoopSeconds.ToString() | Out-Null
    Write-Host 'Fallback login auto-start has been installed in HKCU\\Run.'
}

Write-Host "Repo root: $repoRoot"
Write-Host 'Docker Desktop auto-start has been enabled for the current user.'
Write-Host 'ZynClick monitor auto-start has been enabled for the current user.'
Write-Host 'Windows startup automation has been enabled for Docker and Cloudflare connectivity.'
