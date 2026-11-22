# Windows PowerShell 5.1. Interactive desktop, release install, and port 5173 required.
# Exercise only instances launched by this script. Capture only the manager client.
[CmdletBinding()] param([switch]$OpenNotebook, [switch]$VerifyBrowser)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../target/release").Path
$results = New-Item -ItemType Directory -Path "$PSScriptRoot/../target/manager-smoke-$([Guid]::NewGuid().ToString('N'))"
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
using System.Text;
public static class ManagerQA {
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h,int id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern uint GetDlgItemText(IntPtr h,int id,StringBuilder s,int n);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h,out Rectangle rect);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    public static string Text(IntPtr h,int id){var s=new StringBuilder(512);GetDlgItemText(h,id,s,512);return s.ToString();}
    public static void Capture(IntPtr h,string path) {
        Rectangle r;if(!GetClientRect(h,out r))throw new Exception("Missing manager window");
        using(var image=new Bitmap(r.Width,r.Height)) {
            using(var g=Graphics.FromImage(image)) {
                var dc=g.GetHdc();try {if(!PrintWindow(h,dc,3))throw new Exception("Window capture failed");}
                finally {g.ReleaseHdc(dc);}
            }
            image.Save(path,ImageFormat.Png);
        }
    }
}
"@
[void][ManagerQA]::SetProcessDPIAware()
function Require($condition, $message) { if (!$condition) { throw $message } }
function Await($condition, $message) {
    $clock=[Diagnostics.Stopwatch]::StartNew()
    do { if (& $condition) {return}; Start-Sleep -Milliseconds 80 } while ($clock.Elapsed.TotalSeconds -lt 15)
    throw $message
}
function New-Manager($folder) {
    $p=Start-Process -PassThru -FilePath "$folder/sigmath-host-manager.exe"
    try {
        Await { $p.Refresh(); !$p.HasExited -and $p.MainWindowHandle -ne 0 } 'Manager window unavailable'
        return $p
    } catch { if (!$p.HasExited) {$p.Kill()}; throw }
}
function State($p, $name) {Await { [ManagerQA]::Text($p.MainWindowHandle,201) -eq $name } "Expected manager state $name"}
function Click($p,$id) {
    $control=[ManagerQA]::GetDlgItem($p.MainWindowHandle,$id)
    Require ([ManagerQA]::IsWindowEnabled($control)) "Disabled control $id"
    Require ([ManagerQA]::PostMessage($control,0xf5,0,0)) "Click failed"
}
function Close-Manager($p) {
    if ($p -and !$p.HasExited) {
        [void]$p.CloseMainWindow()
        if (!$p.WaitForExit(10000)) { $p.Kill(); throw 'Manager failed to close normally' }
    }
}
function Service-Process($p) {
    $children=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.Id)" | Where-Object { $_.ExecutablePath -eq "$root\notebook-local-agent.exe" })
    Require ($children.Count -eq 1) 'Expected one exact sibling host'
    $child=[Diagnostics.Process]::GetProcessById($children[0].ProcessId)
    [void]$child.Handle
    # Recheck after retaining the process handle, before using it for crash QA.
    $pinned=Get-CimInstance Win32_Process -Filter "ProcessId=$($child.Id)"
    Require (!$child.HasExited -and $pinned.ParentProcessId -eq $p.Id -and
        $pinned.ExecutablePath -eq "$root\notebook-local-agent.exe" -and
        $pinned.CreationDate -eq $children[0].CreationDate) 'Owned child identity changed'
    return $child
}
function Snapshot($p,$name) {
    [ManagerQA]::Capture($p.MainWindowHandle,(Join-Path $results.FullName "$name.png"))
}
$p=$null
$collision=$null
try {
    $p=New-Manager $root
    State $p 'Stopped'
    Require (![ManagerQA]::IsWindowEnabled([ManagerQA]::GetDlgItem($p.MainWindowHandle,103))) 'Open enabled before Start'
    Snapshot $p 'stopped'
    # Bind our own exclusive disposable listener. Never stop a pre-existing listener.
    $collision=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,5173)
    $collision.ExclusiveAddressUse=$true
    $collision.Start()
    Click $p 101
    State $p 'Error'
    Require ([ManagerQA]::Text($p.MainWindowHandle,202).Contains('Port 5173')) 'Port failure misclassified'
    Require ($collision.Server.IsBound) 'Unrelated listener lost'
    $collision.Stop(); $collision=$null
    Click $p 101
    State $p 'Running'
    $child=Service-Process $p
    $index=Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -MaximumRedirection 0 'http://127.0.0.1:5173/'
    Require ($index.StatusCode -eq 200 -and $index.Content.Contains('<title>Sigmath Notebook</title>')) 'Packaged index unavailable'
    $brand=Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -MaximumRedirection 0 'http://127.0.0.1:5173/brand/sigmath-mark.webp'
    Require ($brand.Headers['Content-Type'] -match 'image/webp') 'Brand missing'
    Snapshot $p 'running'
    if ($OpenNotebook) {
        Click $p 103
        Await { [ManagerQA]::Text($p.MainWindowHandle,202).Contains('Sent the notebook address') } 'Shell open failed'
    }
    if ($VerifyBrowser) {
        node "$PSScriptRoot/host-manager-browser.cjs"
        Require ($LASTEXITCODE -eq 0) 'Managed-host browser checks failed'
    }
    $p.Refresh(); $child.Refresh()
    Write-Output "Running sample: manager working set $($p.WorkingSet64) bytes; owned host $($child.WorkingSet64) bytes."
    Click $p 102
    State $p 'Stopped'
    Require ($child.WaitForExit(1000) -and $child.ExitCode -eq 0) 'Graceful stop unconfirmed'
    Click $p 101
    State $p 'Running'
    $child=Service-Process $p
    Close-Manager $p
    Require ($child.WaitForExit(1000) -and $child.ExitCode -eq 0) 'Window-close drain unconfirmed'
    $p=New-Manager $root
    Click $p 101
    State $p 'Running'
    $child=Service-Process $p
    $child.Kill()
    Require ($child.WaitForExit(3000)) 'Injected owned host exit unconfirmed'
    State $p 'Error'
    Require ([ManagerQA]::Text($p.MainWindowHandle,202).Contains('Host exited unexpectedly')) 'Unexpected exit misclassified'
    Require (![ManagerQA]::IsWindowEnabled([ManagerQA]::GetDlgItem($p.MainWindowHandle,103))) 'Open enabled after crash'
    Click $p 101
    State $p 'Running'
    $child=Service-Process $p
    $p.Kill()
    Require ($p.WaitForExit(3000) -and $child.WaitForExit(3000)) 'Job cleanup after manager death unconfirmed'

    $bare=New-Item -ItemType Directory -Path "$results/bare"
    Copy-Item -LiteralPath "$root/sigmath-host-manager.exe" -Destination $bare.FullName
    $p=New-Manager $bare.FullName
    Click $p 101
    State $p 'Error'
    Require ([ManagerQA]::Text($p.MainWindowHandle,202).Contains('executable missing')) 'Missing executable misclassified'
    Copy-Item -LiteralPath "$root/notebook-local-agent.exe" -Destination $bare.FullName
    Click $p 101
    Await { [ManagerQA]::Text($p.MainWindowHandle,202).Contains('bundle missing or invalid') } 'Missing bundle misclassified'
    State $p 'Error'
    Write-Output "PASS manager lifecycle, collision, bundle and owned job cleanup. Captures: $results"
} finally {
    if ($collision) { $collision.Stop() }
    Close-Manager $p
}
