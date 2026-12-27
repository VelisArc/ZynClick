param(
    [string]$PrimaryDomain = 'zynclick.online',
    [string[]]$AlternativeDomains = @('www.zynclick.online'),
    [string]$OutputDirectory = '',
    [int]$RenewBeforeDays = 30,
    [int]$ValidDays = 825,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path ([System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))) 'deploy\certs'
}

$allDomains = @($PrimaryDomain) + @($AlternativeDomains | Where-Object { $_ -and $_ -ne $PrimaryDomain })
$certPath = Join-Path $OutputDirectory "$PrimaryDomain.crt"
$keyPath = Join-Path $OutputDirectory "$PrimaryDomain.key"
$metaPath = Join-Path $OutputDirectory "$PrimaryDomain.json"

function Convert-BytesToPem {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Label,
        [Parameter(Mandatory = $true)]
        [byte[]]$Bytes
    )

    $base64 = [Convert]::ToBase64String($Bytes)
    $wrapped = ($base64 -split '(.{1,64})' | Where-Object { $_ })
    return @(
        "-----BEGIN $Label-----"
        $wrapped
        "-----END $Label-----"
        ''
    ) -join [Environment]::NewLine
}

function Read-PemCertificate {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path
    )

    if (-not (Test-Path $Path)) {
        return $null
    }

    $content = Get-Content -Path $Path -Raw
    $match = [regex]::Match($content, '-----BEGIN CERTIFICATE-----(?<body>.*?)-----END CERTIFICATE-----', 'Singleline')
    if (-not $match.Success) {
        return $null
    }

    $base64 = ($match.Groups['body'].Value -replace '\s', '')
    $bytes = [Convert]::FromBase64String($base64)
    return [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($bytes)
}

function Test-CertificateFresh {
    param(
        [Parameter(Mandatory = $true)]
        [System.Security.Cryptography.X509Certificates.X509Certificate2]$Certificate
    )

    return $Certificate.NotAfter -gt (Get-Date).AddDays($RenewBeforeDays)
}

function Ensure-TrustedRoot {
    param(
        [Parameter(Mandatory = $true)]
        [System.Security.Cryptography.X509Certificates.X509Certificate2]$Certificate
    )

    $store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root', 'CurrentUser')
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
    try {
        $existing = @($store.Certificates | Where-Object { $_.Thumbprint -eq $Certificate.Thumbprint })
        if (-not $existing) {
            $duplicates = @($store.Certificates | Where-Object { $_.Subject -eq $Certificate.Subject })
            foreach ($duplicate in $duplicates) {
                $store.Remove($duplicate)
            }
            $store.Add($Certificate)
            return $true
        }
        return $false
    } finally {
        $store.Close()
    }
}

function New-TrustedCertificate {
    $rsa = [System.Security.Cryptography.RSA]::Create(2048)
    try {
        $dn = [System.Security.Cryptography.X509Certificates.X500DistinguishedName]::new("CN=$PrimaryDomain")
        $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
            $dn,
            $rsa,
            [System.Security.Cryptography.HashAlgorithmName]::SHA256,
            [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
        )

        $request.CertificateExtensions.Add(
            [System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true)
        )
        $request.CertificateExtensions.Add(
            [System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(
                [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor
                [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment,
                $true
            )
        )
        $eku = [System.Security.Cryptography.OidCollection]::new()
        $eku.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1', 'Server Authentication')) | Out-Null
        $request.CertificateExtensions.Add(
            [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($eku, $false)
        )

        $sanBuilder = New-Object System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder
        foreach ($domain in $allDomains) {
            $sanBuilder.AddDnsName($domain)
        }
        $request.CertificateExtensions.Add($sanBuilder.Build($true))

        $notBefore = [DateTimeOffset]::UtcNow.AddDays(-1)
        $notAfter = $notBefore.AddDays([Math]::Max(90, $ValidDays))
        $certificate = $request.CreateSelfSigned($notBefore, $notAfter)

        New-Item -Path $OutputDirectory -ItemType Directory -Force | Out-Null
        $privateKeyBytes = $null
        if ($rsa -is [System.Security.Cryptography.RSACng]) {
            $privateKeyBytes = $rsa.Key.Export([System.Security.Cryptography.CngKeyBlobFormat]::Pkcs8PrivateBlob)
        } else {
            throw 'Unsupported RSA provider for PEM export.'
        }

        Set-Content -Path $certPath -Value (Convert-BytesToPem -Label 'CERTIFICATE' -Bytes $certificate.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert)) -Encoding ASCII
        Set-Content -Path $keyPath -Value (Convert-BytesToPem -Label 'PRIVATE KEY' -Bytes $privateKeyBytes) -Encoding ASCII

        @{
            changed = $true
            certificate = $certificate
        }
    } finally {
        $rsa.Dispose()
    }
}

$existingCertificate = Read-PemCertificate -Path $certPath
$keyExists = Test-Path $keyPath
$changed = $false

if (-not $existingCertificate -or -not $keyExists -or -not (Test-CertificateFresh -Certificate $existingCertificate)) {
    $result = New-TrustedCertificate
    $certificate = $result.certificate
    $changed = $result.changed
} else {
    $certificate = $existingCertificate
}

$trustChanged = Ensure-TrustedRoot -Certificate $certificate
$metadata = @{
    primaryDomain = $PrimaryDomain
    domains = $allDomains
    thumbprint = $certificate.Thumbprint
    notAfter = $certificate.NotAfter.ToUniversalTime().ToString('o')
    certPath = $certPath
    keyPath = $keyPath
}
$metadata | ConvertTo-Json | Set-Content -Path $metaPath -Encoding ASCII

$payload = [ordered]@{
    changed = [bool]($changed -or $trustChanged)
    thumbprint = $certificate.Thumbprint
    notAfter = $certificate.NotAfter.ToUniversalTime().ToString('o')
    certPath = $certPath
    keyPath = $keyPath
}

if ($Json) {
    $payload | ConvertTo-Json -Compress
} else {
    Write-Host "TLS certificate ready for $PrimaryDomain"
    Write-Host "Certificate: $certPath"
    Write-Host "Key: $keyPath"
    Write-Host "Expires: $($payload.notAfter)"
}
