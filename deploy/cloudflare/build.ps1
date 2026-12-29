$ErrorActionPreference = "Stop"

$ProjectRoot = Resolve-Path "$PSScriptRoot\..\.."
$FrontendRoot = "$ProjectRoot\legacy-frontend"
$Out = "$ProjectRoot\deploy\cloudflare\dist"
$TemplateDir = "$ProjectRoot\deploy\cloudflare"

Write-Host "Cleaning output directory..." -ForegroundColor Cyan
if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
New-Item -ItemType Directory -Path $Out -Force | Out-Null

if (-not (Test-Path $FrontendRoot)) {
    throw "Frontend source not found at $FrontendRoot"
}

Write-Host "Copying frontend files from legacy-frontend..." -ForegroundColor Cyan

Get-ChildItem "$FrontendRoot\*.html" | ForEach-Object { Copy-Item $_.FullName $Out }
Get-ChildItem "$FrontendRoot\*.css" | ForEach-Object { Copy-Item $_.FullName $Out }

@("script.js", "app-config.js", "app-shell-boot.js", "workspace-boot.js", "campaign-forecast.js", "campaign-portfolio.js", "sw.js") | ForEach-Object {
    $f = Join-Path $FrontendRoot $_
    if (Test-Path $f) { Copy-Item $f $Out }
}

@("site.webmanifest", "robots.txt", "sitemap.xml", "ads.txt") | ForEach-Object {
    $f = Join-Path $FrontendRoot $_
    if (Test-Path $f) { Copy-Item $f $Out }
}

$gemini = Join-Path $FrontendRoot "zynclick-mark.png"
if (Test-Path $gemini) { Copy-Item $gemini $Out }

$assetsDir = Join-Path $FrontendRoot "assets"
if (Test-Path $assetsDir) { Copy-Item $assetsDir "$Out\assets" -Recurse }

$workflowsDir = Join-Path $FrontendRoot "workflows"
if (Test-Path $workflowsDir) { Copy-Item $workflowsDir "$Out\workflows" -Recurse }

New-Item -ItemType Directory -Path "$Out\uploads" -Force | Out-Null

# ── Generate runtime config from templates ──
$env:PUBLIC_API_URL = if ($env:PUBLIC_API_URL) { $env:PUBLIC_API_URL } else { "https://api.yourdomain.com" }
$env:PUBLIC_SITE_URL = if ($env:PUBLIC_SITE_URL) { $env:PUBLIC_SITE_URL } else { "https://yourdomain.com" }

Write-Host "Generating app-config.js from template..." -ForegroundColor Cyan
$appConfig = (Get-Content "$TemplateDir\app-config.template.js" -Raw)
$appConfig = $appConfig -replace '\${PUBLIC_API_URL}', $env:PUBLIC_API_URL
$appConfig = $appConfig -replace '\${PUBLIC_SITE_URL}', $env:PUBLIC_SITE_URL
$appConfig = $appConfig -replace '\${API_FALLBACK_URLS}', ($env:API_FALLBACK_URLS -or "")
$appConfig = $appConfig -replace '\${PUBLIC_FIREBASE_API_KEY}', ($env:PUBLIC_FIREBASE_API_KEY -or "")
$appConfig = $appConfig -replace '\${PUBLIC_FIREBASE_AUTH_DOMAIN}', ($env:PUBLIC_FIREBASE_AUTH_DOMAIN -or "")
$appConfig = $appConfig -replace '\${PUBLIC_FIREBASE_PROJECT_ID}', ($env:PUBLIC_FIREBASE_PROJECT_ID -or "")
$appConfig = $appConfig -replace '\${PUBLIC_FIREBASE_STORAGE_BUCKET}', ($env:PUBLIC_FIREBASE_STORAGE_BUCKET -or "")
$appConfig = $appConfig -replace '\${PUBLIC_FIREBASE_MESSAGING_SENDER_ID}', ($env:PUBLIC_FIREBASE_MESSAGING_SENDER_ID -or "")
$appConfig = $appConfig -replace '\${PUBLIC_FIREBASE_APP_ID}', ($env:PUBLIC_FIREBASE_APP_ID -or "")
$appConfig = $appConfig -replace '\${PUBLIC_FIREBASE_MEASUREMENT_ID}', ($env:PUBLIC_FIREBASE_MEASUREMENT_ID -or "")
Set-Content -Path "$Out\app-config.js" -Value $appConfig

Write-Host "Generating _redirects from template..." -ForegroundColor Cyan
$redirects = (Get-Content "$TemplateDir\_redirects.template" -Raw)
$redirects = $redirects -replace '\${PUBLIC_API_URL}', $env:PUBLIC_API_URL
Set-Content -Path "$Out\_redirects" -Value $redirects

Copy-Item "$TemplateDir\_headers" "$Out\_headers"

$fileCount = (Get-ChildItem $Out -Recurse -File).Count
Write-Host "`nFrontend build output ready at: $Out" -ForegroundColor Green
Write-Host "Total files: $fileCount" -ForegroundColor Green
