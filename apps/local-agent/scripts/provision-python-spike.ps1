param([switch]$VerifyOnly)
$ErrorActionPreference = 'Stop'
$packageRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$manifest = Get-Content -LiteralPath (Join-Path $packageRoot 'python-spike-manifest.json') -Raw | ConvertFrom-Json
$managed = Join-Path $packageRoot 'target/python-managed'
$installation = Join-Path $managed $manifest.key
$archive = Join-Path $packageRoot 'target/cpython-3.13.18-20261026.tar.gz'

function Verify-Installation {
    if ((Get-Content -LiteralPath (Join-Path $installation 'BUILD') -Raw).Trim() -ne $manifest.build) { throw 'Managed build mismatch' }
    foreach ($file in $manifest.installed_files.PSObject.Properties) {
        if ((Get-FileHash -LiteralPath (Join-Path $installation $file.Name) -Algorithm SHA256).Hash -ne $file.Value) { throw 'Managed runtime hash mismatch' }
    }
    Write-Output 'PASS pinned managed runtime files (no interpreter execution)'
}

if (Test-Path -LiteralPath $installation) {
    Verify-Installation
    exit 0
}
if ($VerifyOnly) { throw 'Pinned managed installation missing; explicit provisioning required' }
$uv = (Get-Command uv -CommandType Application).Source
if ((& $uv --version) -notmatch '^uv 0\.13\.6(?: |$)') { throw 'This spike requires uv 0.13.6' }
# Refuse inherited download policy/mirror overrides; never silently select another artifact.
foreach ($variable in @('UV_PYTHON_DOWNLOADS_JSON_URL', 'UV_PYTHON_INSTALL_MIRROR', 'UV_PYTHON_DOWNLOADS_BASE_URL', 'UV_PYTHON_INSTALL_DIR')) {
    if ([Environment]::GetEnvironmentVariable($variable)) { throw 'Remove inherited uv Python source/location overrides in this shell' }
}
$catalog = & $uv python list $manifest.key --only-downloads --all-versions --show-urls --output-format json --offline --no-config --no-python-downloads
if ($LASTEXITCODE -ne 0) { throw 'uv catalog failed' }
$entries = @($catalog | ConvertFrom-Json)
if ($entries.Count -ne 1 -or $entries[0].url -ne $manifest.url -or $entries[0].key -ne $manifest.key) { throw 'Pinned artifact not available from this uv catalog' }
New-Item -ItemType Directory -Force -Path (Split-Path $archive) | Out-Null
if (!(Test-Path -LiteralPath $archive)) { Invoke-WebRequest -UseBasicParsing -Uri $manifest.url -OutFile $archive }
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $manifest.sha256) { throw 'Archive checksum mismatch; nothing installed' }
& $uv python install $manifest.key --install-dir $managed --no-bin --no-registry --no-config --cache-dir (Join-Path $packageRoot 'target/uv-cache')
if ($LASTEXITCODE -ne 0) { throw 'Managed provisioning failed' }
Verify-Installation
