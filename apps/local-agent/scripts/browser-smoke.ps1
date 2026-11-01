$ErrorActionPreference = 'Stop'
# Node/Edge are already installed. No npm packages or global configuration.
node (Join-Path $PSScriptRoot 'browser-smoke.mjs')
exit $LASTEXITCODE
