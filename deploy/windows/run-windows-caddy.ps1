$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$envFilePath = Join-Path $repoRoot '.env'
$configPath = Join-Path $PSScriptRoot 'Caddyfile'
$stateDir = Join-Path $repoRoot '.zynclick-auto'
$stdoutLogPath = Join-Path $stateDir 'windows-caddy.stdout.log'
$stderrLogPath = Join-Path $stateDir 'windows-caddy.stderr.log'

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

$caddyPath = Get-DotEnvValue -Name 'WINDOWS_CADDY_PATH'
if (-not $caddyPath) {
    $caddyPath = Join-Path $env:USERPROFILE 'Downloads\caddy_windows_amd64.exe'
}

if (-not (Test-Path $caddyPath)) {
    throw "Windows Caddy binary not found: $caddyPath"
}

if (-not (Test-Path $configPath)) {
    throw "Windows Caddy config not found: $configPath"
}

if (-not (Test-Path $stateDir)) {
    New-Item -Path $stateDir -ItemType Directory -Force | Out-Null
}

$email = Get-DotEnvValue -Name 'LETSENCRYPT_EMAIL'
if (-not $email) {
    $email = 'zynclickofficial@gmail.com'
}

$env:LETSENCRYPT_EMAIL = $email
$process = Start-Process -FilePath $caddyPath `
    -ArgumentList @('run', '--config', $configPath, '--adapter', 'caddyfile') `
    -WorkingDirectory $repoRoot `
    -RedirectStandardOutput $stdoutLogPath `
    -RedirectStandardError $stderrLogPath `
    -WindowStyle Hidden `
    -PassThru `
    -Wait

exit $process.ExitCode
