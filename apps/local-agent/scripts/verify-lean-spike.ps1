# Read-only verification of the existing installation. No provisioning or execution.
$ErrorActionPreference = 'Stop'
$package = Split-Path $PSScriptRoot -Parent
$manifest = Get-Content (Join-Path $package 'lean-spike-manifest.json') -Raw | ConvertFrom-Json
if ($manifest.version -ne 1 -or $manifest.toolchain -cne 'leanprover/lean4:v4.35.0' -or
    $manifest.commit -cne 'eb6cafb7290e8bd5f2937522d8d804f58f02bafc') { throw 'Manifest identity mismatch' }
$managed = Join-Path $env:USERPROFILE '.elan/toolchains/leanprover--lean4---v4.35.0'
$fixtures = Join-Path $package 'tests/fixtures/lean'
if ((Get-Content (Join-Path $fixtures 'lean-toolchain') -Raw).Trim() -cne $manifest.toolchain) {
    throw 'Fixture toolchain pin mismatch'
}
foreach ($group in @(@{root=$managed;files=$manifest.runtime_files}, @{root=$fixtures;files=$manifest.fixtures})) {
    foreach ($identity in $group.files) {
        $file = Get-Item -LiteralPath (Join-Path $group.root $identity.path)
        if ($file.Length -ne $identity.size -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $identity.sha256) {
            throw "Fingerprint mismatch: $($identity.path)"
        }
    }
}
$bytes = [IO.File]::ReadAllBytes((Join-Path $managed 'bin/lean.exe'))
$offset = [BitConverter]::ToUInt32($bytes, 60)
if ($bytes[0] -ne 77 -or $bytes[1] -ne 90 -or [BitConverter]::ToUInt32($bytes, $offset) -ne 17744 -or
    [BitConverter]::ToUInt16($bytes, $offset + 4) -ne 34404) { throw 'Expected Windows x64 PE' }
Write-Output "PASS: $($manifest.toolchain), commit $($manifest.commit), Windows x64"
Write-Output "PASS: $($manifest.runtime_files.Count) runtime fingerprints and $($manifest.fixtures.Count) fixture fingerprints; no execution/download"
