param(
    [int]$LoopSeconds = 60,
    [switch]$RunOnce
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$stateDir = Join-Path $repoRoot '.zynclick-auto'
$statePath = Join-Path $stateDir 'state.json'
$logPath = Join-Path $stateDir 'monitor.log'
$windowsCaddyLogPath = Join-Path $stateDir 'windows-caddy.log'
$publicIpPath = Join-Path $stateDir 'public-ip.txt'
$publicDnsIpPath = Join-Path $stateDir 'public-dns-ip.txt'
$dnsNoticePath = Join-Path $stateDir 'dns-manual-update.txt'
$localTlsScript = Join-Path $repoRoot 'deploy\windows\setup-local-tls.ps1'
$windowsCaddyScript = Join-Path $repoRoot 'deploy\windows\run-windows-caddy.ps1'
$windowsCaddyConfigPath = Join-Path $repoRoot 'deploy\windows\Caddyfile'
$dockerCaddyRootCertPath = Join-Path $repoRoot 'deploy\caddy-data\caddy\pki\authorities\local\root.crt'
$dockerCaddyIntermediateCertPath = Join-Path $repoRoot 'deploy\caddy-data\caddy\pki\authorities\local\intermediate.crt'
$envFilePath = Join-Path $repoRoot '.env'
$hostsPath = Join-Path $env:WINDIR 'System32\drivers\etc\hosts'
$containerName = 'zynclick-ubuntu-deploy'
$proxyContainerName = 'zynclick-public-proxy'
$mutexName = 'Global\ZynClickAutoMonitor'
$trackedDomains = @('zynclick.online', 'www.zynclick.online')
$dockerDesktopCandidates = @(
    (Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Docker\Docker\Docker Desktop.exe')
) | Where-Object { $_ -and (Test-Path $_) }
$excludedFragments = @(
    '\.git\',
    '\.zynclick-auto\',
    '\backend\node_modules\',
    '\backend\dist\'
)

function Ensure-StateDirectory {
    if (-not (Test-Path $stateDir)) {
        New-Item -Path $stateDir -ItemType Directory -Force | Out-Null
    }
}

function Write-Log {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Message
    )

    Ensure-StateDirectory
    $timestamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    $line = "[${timestamp}] $Message"
    Add-Content -Path $logPath -Value $line -Encoding ASCII
    Write-Host $line
}

function Get-StateValue {
    param(
        [Parameter(Mandatory = $true)]
        [object]$Object,
        [Parameter(Mandatory = $true)]
        [string]$Name
    )

    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) {
        return ''
    }
    return [string]$property.Value
}

function Get-DotEnvValue {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name
    )

    if (-not (Test-Path $envFilePath)) {
        return ''
    }

    $line = Get-Content -Path $envFilePath -ErrorAction SilentlyContinue |
        Where-Object { $_ -match "^\s*$([Regex]::Escape($Name))=" } |
        Select-Object -First 1
    if (-not $line) {
        return ''
    }

    $value = ($line -split '=', 2)[1].Trim()
    if (
        ($value.StartsWith('"') -and $value.EndsWith('"')) -or
        ($value.StartsWith("'") -and $value.EndsWith("'"))
    ) {
        $value = $value.Substring(1, $value.Length - 2)
    }
    return $value
}

function Test-TruthyValue {
    param(
        [string]$Value
    )

    return [bool]($Value -match '^(?i:true|1|yes|on)$')
}

function Use-WindowsCaddy {
    return (Test-TruthyValue -Value (Get-DotEnvValue -Name 'USE_WINDOWS_CADDY'))
}

function Use-PublicDomainHostsOverride {
    return (Test-TruthyValue -Value (Get-DotEnvValue -Name 'AUTO_HOSTS_PUBLIC_DOMAIN'))
}

function Get-WindowsCaddyPath {
    $configured = Get-DotEnvValue -Name 'WINDOWS_CADDY_PATH'
    if ($configured) {
        return $configured
    }
    return (Join-Path $env:USERPROFILE 'Downloads\caddy_windows_amd64.exe')
}

function Load-State {
    if (-not (Test-Path $statePath)) {
        return @{
            fingerprint = ''
            localIp = ''
            publicIp = ''
            publicDnsIp = ''
            lastDeployUtc = ''
        }
    }

    try {
        $raw = Get-Content -Path $statePath -Raw -ErrorAction Stop
        $parsed = $raw | ConvertFrom-Json -ErrorAction Stop
        return @{
            fingerprint = Get-StateValue -Object $parsed -Name 'fingerprint'
            localIp = Get-StateValue -Object $parsed -Name 'localIp'
            publicIp = Get-StateValue -Object $parsed -Name 'publicIp'
            publicDnsIp = Get-StateValue -Object $parsed -Name 'publicDnsIp'
            lastDeployUtc = Get-StateValue -Object $parsed -Name 'lastDeployUtc'
        }
    } catch {
        Write-Log "State file invalid. Resetting state. $($_.Exception.Message)"
        return @{
            fingerprint = ''
            localIp = ''
            publicIp = ''
            publicDnsIp = ''
            lastDeployUtc = ''
        }
    }
}

function Save-State {
    param(
        [Parameter(Mandatory = $true)]
        [hashtable]$State
    )

    Ensure-StateDirectory
    $State | ConvertTo-Json | Set-Content -Path $statePath -Encoding ASCII
}

function Invoke-DockerCommand {
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Arguments,
        [switch]$IgnoreExitCode
    )

    $output = & docker @Arguments 2>&1
    if (-not $IgnoreExitCode -and $LASTEXITCODE -ne 0) {
        $text = ($output | ForEach-Object { "$_" }) -join [Environment]::NewLine
        throw "docker $($Arguments -join ' ') failed.`n$text"
    }
    return $output
}

function Invoke-DockerStreamingCommand {
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Arguments
    )

    $process = Start-Process -FilePath 'docker' -ArgumentList $Arguments -WorkingDirectory $repoRoot -NoNewWindow -Wait -PassThru
    if ($process.ExitCode -ne 0) {
        throw "docker $($Arguments -join ' ') failed with exit code $($process.ExitCode)."
    }
}

function Get-ComposeArguments {
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Arguments
    )

    return @('compose') + $Arguments
}

function Test-DockerReady {
    try {
        Invoke-DockerCommand -Arguments @('info') -IgnoreExitCode | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Ensure-DockerDesktop {
    if (Test-DockerReady) {
        return
    }

    try {
        $dockerService = Get-Service -Name 'com.docker.service' -ErrorAction SilentlyContinue
        if ($dockerService) {
            if ($dockerService.StartType -ne 'Automatic') {
                Set-Service -Name 'com.docker.service' -StartupType Automatic
            }
            if ($dockerService.Status -ne 'Running') {
                Write-Log 'Starting Docker service.'
                Start-Service -Name 'com.docker.service'
            }
        }
    } catch {
        Write-Log "Docker service start skipped. $($_.Exception.Message)"
    }

    if (-not (Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue)) {
        foreach ($candidate in $dockerDesktopCandidates) {
            Write-Log "Starting Docker Desktop from $candidate"
            Start-Process -FilePath $candidate | Out-Null
            break
        }
    }

    $deadline = (Get-Date).AddMinutes(5)
    while ((Get-Date) -lt $deadline) {
        if (Test-DockerReady) {
            Write-Log 'Docker engine is ready.'
            return
        }
        Start-Sleep -Seconds 5
    }

    throw 'Docker engine did not become ready within 5 minutes.'
}

function Get-PrimaryLocalIPv4 {
    $routes = @(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
        Sort-Object RouteMetric)

    foreach ($route in $routes) {
        $ip = Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route.InterfaceIndex -ErrorAction SilentlyContinue |
            Where-Object {
                $_.IPAddress -notlike '169.254.*' -and
                $_.IPAddress -notlike '127.*'
            } |
            Select-Object -ExpandProperty IPAddress -First 1
        if ($ip) {
            return [string]$ip
        }
    }

    $fallback = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -notlike '169.254.*' -and
            $_.IPAddress -notlike '127.*'
        } |
        Select-Object -ExpandProperty IPAddress -First 1
    return [string]$fallback
}

function Get-PublicIPv4 {
    try {
        $response = Invoke-RestMethod -Uri 'https://api.ipify.org?format=json' -TimeoutSec 15
        return [string]$response.ip
    } catch {
        Write-Log "Public IP lookup failed. $($_.Exception.Message)"
        return ''
    }
}

function Get-PublicDnsIPv4 {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Domain
    )

    try {
        $response = Invoke-RestMethod -Uri "https://dns.google/resolve?name=$Domain&type=A" -TimeoutSec 15
        $records = @($response.Answer) |
            Where-Object { $_.type -eq 1 -and $_.data -match '^\d+\.\d+\.\d+\.\d+$' } |
            Select-Object -ExpandProperty data
        return [string]($records | Select-Object -First 1)
    } catch {
        Write-Log "Public DNS lookup failed for $Domain. $($_.Exception.Message)"
        return ''
    }
}

function Update-DnsNotice {
    param(
        [Parameter(Mandatory = $true)]
        [string]$PublicIp,
        [string]$DnsIp = ''
    )

    Ensure-StateDirectory
    $content = [System.Collections.Generic.List[string]]::new()
    $content.Add("Current public IP: $PublicIp")
    if ($DnsIp) {
        $content.Add("Public DNS A record: $DnsIp")
        if ($DnsIp -eq $PublicIp) {
            $content.Add('DNS status: MATCHED')
        } else {
            $content.Add('DNS status: MISMATCH')
            $content.Add("Action required: update BigRock A record for zynclick.online to $PublicIp")
        }
    } else {
        $content.Add('Public DNS A record: unavailable')
        $content.Add("Action required: verify BigRock A record for zynclick.online points to $PublicIp")
    }
    $content.Add('BigRock DNS was changed manually in this setup.')
    $content.Add('If the public IP changes again, update the A record for zynclick.online to the new IP.')

    $dnsValue = if ($DnsIp) { $DnsIp } else { 'unknown' }
    Set-Content -Path $publicIpPath -Value $PublicIp -Encoding ASCII
    Set-Content -Path $publicDnsIpPath -Value $dnsValue -Encoding ASCII
    Set-Content -Path $dnsNoticePath -Value $content -Encoding ASCII
}

function Test-DnsMismatch {
    param(
        [string]$PublicIp,
        [string]$DnsIp
    )

    return [bool]($PublicIp -and $DnsIp -and $PublicIp -ne $DnsIp)
}

function Update-PublicDnsState {
    param(
        [Parameter(Mandatory = $true)]
        [hashtable]$State,
        [Parameter(Mandatory = $true)]
        [string]$PublicIp
    )

    $dnsIp = Get-PublicDnsIPv4 -Domain 'zynclick.online'
    if ($dnsIp) {
        if ($State.publicDnsIp -ne $dnsIp) {
            Write-Log "Public DNS A record changed to $dnsIp"
        }
        if (Test-DnsMismatch -PublicIp $PublicIp -DnsIp $dnsIp) {
            Write-Log "Public DNS mismatch detected. zynclick.online -> $dnsIp but current public IP is $PublicIp"
        }
        $State.publicDnsIp = $dnsIp
    }
    Update-DnsNotice -PublicIp $PublicIp -DnsIp $dnsIp
}

function Update-HostsMapping {
    param(
        [string]$LocalIp = ''
    )

    Ensure-StateDirectory

    $beginMarker = '# BEGIN ZYNCLICK AUTO'
    $endMarker = '# END ZYNCLICK AUTO'

    $existing = @()
    if (Test-Path $hostsPath) {
        $existing = @(Get-Content -Path $hostsPath -ErrorAction Stop)
    }

    $startIndex = [Array]::IndexOf($existing, $beginMarker)
    $endIndex = [Array]::IndexOf($existing, $endMarker)
    if (Use-PublicDomainHostsOverride) {
        if (-not $LocalIp) {
            return
        }
        $desiredBlock = @($beginMarker) + ($trackedDomains | ForEach-Object { "$LocalIp $_" }) + @($endMarker)

        if ($startIndex -ge 0 -and $endIndex -ge $startIndex) {
            $before = if ($startIndex -gt 0) { $existing[0..($startIndex - 1)] } else { @() }
            $after = if ($endIndex + 1 -lt $existing.Count) { $existing[($endIndex + 1)..($existing.Count - 1)] } else { @() }
            $updated = @($before + $desiredBlock + $after)
        } else {
            $updated = @($existing + '' + $desiredBlock)
        }
    } elseif ($startIndex -ge 0 -and $endIndex -ge $startIndex) {
        $before = if ($startIndex -gt 0) { $existing[0..($startIndex - 1)] } else { @() }
        $after = if ($endIndex + 1 -lt $existing.Count) { $existing[($endIndex + 1)..($existing.Count - 1)] } else { @() }
        $updated = @($before + $after)
    } else {
        return
    }

    $currentText = ($existing -join "`r`n").Trim()
    $updatedText = ($updated -join "`r`n").Trim()
    if ($currentText -eq $updatedText) {
        return
    }

    try {
        Set-Content -Path $hostsPath -Value (($updated -join "`r`n") + "`r`n") -Encoding ASCII
        if (Use-PublicDomainHostsOverride) {
            Write-Log "Updated hosts file for $($trackedDomains -join ', ') -> $LocalIp"
        } else {
            Write-Log "Removed managed hosts override for $($trackedDomains -join ', ')."
        }
    } catch {
        Write-Log "Hosts file update failed. Run installer or task with admin rights. $($_.Exception.Message)"
    }
}

function Ensure-FirewallRule {
    param(
        [Parameter(Mandatory = $true)]
        [string]$DisplayName,
        [Parameter(Mandatory = $true)]
        [int]$Port
    )

    try {
        $rule = Get-NetFirewallRule -DisplayName $DisplayName -ErrorAction SilentlyContinue
        if (-not $rule) {
            New-NetFirewallRule -DisplayName $DisplayName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Any | Out-Null
            Write-Log "Firewall rule ensured: $DisplayName"
        }
    } catch {
        Write-Log "Firewall rule skipped for port $Port. $($_.Exception.Message)"
    }
}

function Ensure-FirewallRules {
    Ensure-FirewallRule -DisplayName 'ZynClick HTTP 80' -Port 80
    Ensure-FirewallRule -DisplayName 'ZynClick HTTPS 443' -Port 443
    Ensure-FirewallRule -DisplayName 'ZynClick HTTP 8080' -Port 8080
}

function Ensure-LocalTls {
    if (-not (Test-Path $localTlsScript)) {
        return $false
    }

    try {
        $result = & powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File $localTlsScript -Json
        if (-not $result) {
            return $false
        }
        $payload = $result | ConvertFrom-Json
        if ($payload.changed) {
            Write-Log "Local TLS certificate refreshed. Expires $($payload.notAfter)"
            return $true
        }
        return $false
    } catch {
        Write-Log "Local TLS setup skipped. $($_.Exception.Message)"
        return $false
    }
}

function Get-RepositoryFingerprint {
    $files = Get-ChildItem -Path $repoRoot -Recurse -File | Where-Object {
        $fullName = $_.FullName
        foreach ($fragment in $excludedFragments) {
            if ($fullName -like "*$fragment*") {
                return $false
            }
        }
        return $true
    } | Sort-Object FullName

    $builder = New-Object System.Text.StringBuilder
    foreach ($file in $files) {
        $relativePath = $file.FullName.Substring($repoRoot.Length).TrimStart('\')
        [void]$builder.AppendLine("$relativePath|$($file.Length)|$($file.LastWriteTimeUtc.Ticks)")
    }

    $bytes = [System.Text.Encoding]::UTF8.GetBytes($builder.ToString())
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha.ComputeHash($bytes)
    } finally {
        $sha.Dispose()
    }
    return ([BitConverter]::ToString($hash)).Replace('-', '').ToLowerInvariant()
}

function Get-ContainerHealth {
    $output = Invoke-DockerCommand -Arguments @(
        'inspect',
        '--format',
        '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}',
        $containerName
    ) -IgnoreExitCode
    if ($LASTEXITCODE -ne 0) {
        return ''
    }
    return [string](($output | Select-Object -First 1) -as [string]).Trim()
}

function Get-ContainerStatus {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name
    )

    $output = Invoke-DockerCommand -Arguments @(
        'inspect',
        '--format',
        '{{.State.Status}}',
        $Name
    ) -IgnoreExitCode
    if ($LASTEXITCODE -ne 0) {
        return ''
    }
    return [string](($output | Select-Object -First 1) -as [string]).Trim()
}

function Get-WindowsCaddyProcess {
    if (-not (Test-Path $windowsCaddyScript)) {
        return $null
    }

    return Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object {
            $_.Name -eq 'powershell.exe' -and
            $_.CommandLine -like "*run-windows-caddy.ps1*"
        } |
        Select-Object -First 1
}

function Stop-WindowsCaddyProcess {
    $process = Get-WindowsCaddyProcess
    if ($null -eq $process) {
        return
    }

    try {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
        Write-Log 'Stopped Windows Caddy process.'
    } catch {
        Write-Log "Failed to stop Windows Caddy process. $($_.Exception.Message)"
    }
}

function Ensure-WindowsCaddy {
    if (-not (Use-WindowsCaddy)) {
        Stop-WindowsCaddyProcess
        return
    }

    $caddyPath = Get-WindowsCaddyPath
    if (-not (Test-Path $caddyPath)) {
        Write-Log "Windows Caddy binary not found: $caddyPath"
        return
    }

    if (-not (Test-Path $windowsCaddyConfigPath)) {
        Write-Log "Windows Caddy config not found: $windowsCaddyConfigPath"
        return
    }

    if (Get-WindowsCaddyProcess) {
        return
    }

    Ensure-StateDirectory
    New-Item -Path $windowsCaddyLogPath -ItemType File -Force | Out-Null
    Start-Process -FilePath 'powershell.exe' `
        -ArgumentList @(
            '-NoLogo',
            '-NoProfile',
            '-WindowStyle',
            'Hidden',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            $windowsCaddyScript
        ) `
        -WorkingDirectory $repoRoot `
        -WindowStyle Hidden | Out-Null
    Write-Log "Started Windows Caddy using $caddyPath"
}

function Ensure-DockerCaddyRootTrusted {
    if (Use-WindowsCaddy) {
        return
    }

    if (-not (Test-Path $dockerCaddyRootCertPath)) {
        return
    }

    try {
        $rootCertificate = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($dockerCaddyRootCertPath)
        $rootStorePath = 'Cert:\CurrentUser\Root'
        $intermediateStorePath = 'Cert:\CurrentUser\CA'

        Get-ChildItem -Path $rootStorePath -ErrorAction SilentlyContinue |
            Where-Object {
                $_.Subject -like 'CN=Caddy Local Authority*' -and
                $_.Thumbprint -ne $rootCertificate.Thumbprint
            } |
            ForEach-Object {
                Remove-Item -Path $_.PSPath -Force -ErrorAction SilentlyContinue
            }

        $existingRoot = Get-ChildItem -Path $rootStorePath -ErrorAction SilentlyContinue |
            Where-Object { $_.Thumbprint -eq $rootCertificate.Thumbprint } |
            Select-Object -First 1
        if (-not $existingRoot) {
            Import-Certificate -FilePath $dockerCaddyRootCertPath -CertStoreLocation $rootStorePath | Out-Null
            Write-Log 'Trusted Docker Caddy local root certificate for current user.'
        }

        if (Test-Path $dockerCaddyIntermediateCertPath) {
            $intermediateCertificate = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($dockerCaddyIntermediateCertPath)

            Get-ChildItem -Path $intermediateStorePath -ErrorAction SilentlyContinue |
                Where-Object {
                    $_.Subject -like 'CN=Caddy Local Authority - ECC Intermediate*' -and
                    $_.Thumbprint -ne $intermediateCertificate.Thumbprint
                } |
                ForEach-Object {
                    Remove-Item -Path $_.PSPath -Force -ErrorAction SilentlyContinue
                }

            $existingIntermediate = Get-ChildItem -Path $intermediateStorePath -ErrorAction SilentlyContinue |
                Where-Object { $_.Thumbprint -eq $intermediateCertificate.Thumbprint } |
                Select-Object -First 1
            if (-not $existingIntermediate) {
                Import-Certificate -FilePath $dockerCaddyIntermediateCertPath -CertStoreLocation $intermediateStorePath | Out-Null
                Write-Log 'Trusted Docker Caddy local intermediate certificate for current user.'
            }
        }
    } catch {
        Write-Log "Docker Caddy root trust import failed. $($_.Exception.Message)"
    }
}

function Wait-For-HealthyContainer {
    $deadline = (Get-Date).AddMinutes(5)
    while ((Get-Date) -lt $deadline) {
        $health = Get-ContainerHealth
        if ($health -eq 'healthy') {
            Write-Log 'Container is healthy.'
            return
        }
        Start-Sleep -Seconds 5
    }

    throw 'Container did not become healthy within 5 minutes.'
}

function Wait-For-RunningContainer {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name
    )

    $deadline = (Get-Date).AddMinutes(2)
    while ((Get-Date) -lt $deadline) {
        if ((Get-ContainerStatus -Name $Name) -eq 'running') {
            Write-Log "$Name is running."
            return
        }
        Start-Sleep -Seconds 5
    }

    throw "$Name did not reach running state within 2 minutes."
}

function Remove-ContainerIfPresent {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name
    )

    $status = Get-ContainerStatus -Name $Name
    if (-not $status) {
        return
    }

    Invoke-DockerCommand -Arguments @('rm', '-f', $Name) -IgnoreExitCode | Out-Null
}

function Ensure-Deployment {
    param(
        [Parameter(Mandatory = $true)]
        [bool]$BuildRequired
    )

    Invoke-DockerStreamingCommand -Arguments @('volume', 'create', 'zynclick-ubuntu-persist')

    if ($BuildRequired) {
        Write-Log 'Repository change detected. Rebuilding and redeploying container.'
        Invoke-DockerStreamingCommand -Arguments (Get-ComposeArguments -Arguments @('build', 'ubuntu-app'))
    }

    if (-not $BuildRequired) {
        Write-Log 'Ensuring deployment is running.'
    }

    Invoke-DockerCommand -Arguments (Get-ComposeArguments -Arguments @('down', '--remove-orphans')) -IgnoreExitCode | Out-Null
    Remove-ContainerIfPresent -Name $proxyContainerName
    $services = @('ubuntu-app')
    if (-not (Use-WindowsCaddy)) {
        $services += 'caddy'
    }
    Invoke-DockerStreamingCommand -Arguments (Get-ComposeArguments -Arguments (@('up', '-d') + $services))
    Wait-For-HealthyContainer
    if (-not (Use-WindowsCaddy)) {
        Wait-For-RunningContainer -Name $proxyContainerName
    }
}

function Run-AutomationPass {
    param(
        [Parameter(Mandatory = $true)]
        [hashtable]$State
    )

    Ensure-DockerDesktop
    Ensure-FirewallRules

    $localIp = Get-PrimaryLocalIPv4
    if ($localIp) {
        if ($State.localIp -ne $localIp) {
            Write-Log "Local IPv4 changed to $localIp"
        }
        Update-HostsMapping -LocalIp $localIp
        $State.localIp = $localIp
    }

    $publicIp = Get-PublicIPv4
    if ($publicIp) {
        if ($State.publicIp -ne $publicIp) {
            Write-Log "Public IPv4 changed to $publicIp"
        }
        $State.publicIp = $publicIp
        Update-PublicDnsState -State $State -PublicIp $publicIp
    }

    $tlsChanged = Ensure-LocalTls
    $fingerprint = Get-RepositoryFingerprint
    $health = Get-ContainerHealth
    $buildRequired = $State.fingerprint -ne $fingerprint
    $needsStart = $health -ne 'healthy' -or $tlsChanged

    if ($buildRequired -or $needsStart) {
        Ensure-Deployment -BuildRequired:$buildRequired
        $State.fingerprint = $fingerprint
        $State.lastDeployUtc = [DateTime]::UtcNow.ToString('o')
    }

    Ensure-WindowsCaddy
    Ensure-DockerCaddyRootTrusted

    Save-State -State $State
}

$mutexCreated = $false
$mutex = New-Object System.Threading.Mutex($true, $mutexName, [ref]$mutexCreated)

if (-not $mutexCreated) {
    Write-Host 'ZynClick auto monitor is already running.'
    exit 0
}

try {
    Ensure-StateDirectory
    Write-Log 'ZynClick auto monitor started.'
    $state = Load-State

    do {
        try {
            Run-AutomationPass -State $state
        } catch {
            Write-Log "Automation pass failed. $($_.Exception.Message)"
        }

        if ($RunOnce) {
            break
        }

        Start-Sleep -Seconds ([Math]::Max(15, $LoopSeconds))
    } while ($true)
} finally {
    $mutex.ReleaseMutex() | Out-Null
    $mutex.Dispose()
}
