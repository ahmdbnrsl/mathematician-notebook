# Test-only ConPTY bridge for the fixed release host, never shipped in its bundle.
# Real --notebook-host still requires a native console; no production bypass.
# API/lifetime model: https://learn.microsoft.com/en-us/windows/console/creating-a-pseudoconsole-session
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'NotebookHostConsole.cs')
$binary = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../target/release/notebook-local-agent.exe'))
exit [NotebookHostConsole]::Run($binary)
