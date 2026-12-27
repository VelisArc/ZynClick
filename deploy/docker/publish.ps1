param(
    [string]$Namespace,
    [string]$Tag = "latest",
    [string]$HttpPort = "8080",
    [string]$ApiPort = "3001",
    [string]$BackendEnvFile,
    [string]$FrontendEnvFile
)

$dockerBin = "C:\Program Files\Docker\Docker\resources\bin"
$dockerExe = Join-Path $dockerBin "docker.exe"

if (-not (Test-Path $dockerExe)) {
    throw "docker.exe not found at $dockerExe"
}

if ([string]::IsNullOrWhiteSpace($Namespace)) {
    throw "Pass -Namespace <dockerhub-namespace>."
}

function Import-EnvFile {
    param([string]$Path)

    if ([string]::IsNullOrWhiteSpace($Path)) {
        return
    }

    if (-not (Test-Path $Path)) {
        throw "Env file not found: $Path"
    }

    Get-Content $Path | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) {
            return
        }
        $parts = $line.Split("=", 2)
        if ($parts.Count -ne 2) {
            return
        }
        $key = $parts[0].Trim()
        $value = $parts[1]
        if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        Set-Item -Path "Env:$key" -Value $value
    }
}

$env:PATH = "$dockerBin;$env:PATH"
$env:DOCKER_IMAGE_NAMESPACE = $Namespace
$env:DOCKER_IMAGE_TAG = $Tag
$env:HTTP_PORT = $HttpPort
$env:API_PORT = $ApiPort

Import-EnvFile -Path $BackendEnvFile
Import-EnvFile -Path $FrontendEnvFile

& $dockerExe compose up -d --build
if ($LASTEXITCODE -ne 0) {
    throw "docker compose up -d --build failed."
}

& $dockerExe push "$Namespace/zynclick-backend:$Tag"
if ($LASTEXITCODE -ne 0) {
    throw "Backend image push failed."
}

& $dockerExe push "$Namespace/zynclick-frontend:$Tag"
if ($LASTEXITCODE -ne 0) {
    throw "Frontend image push failed."
}
