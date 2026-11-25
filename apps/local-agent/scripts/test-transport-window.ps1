param([int]$Bridge,[ValidatePattern('^[a-f0-9]{32}$')][string]$Request,[ValidatePattern('^[a-f0-9]{64}$')][string]$Digest,[ValidateSet('run','deny','cancelTree','deathTree','watchLean')][string]$Action,[ValidateSet('Python','Lean')][string]$Language='Python')
$ErrorActionPreference='Stop'
$samples=@('print(10 + 20)',"raise ValueError('fixed-test')",'if :',"import time`nwhile True: time.sleep(1)","print('x'*200000)","import subprocess, sys, time`nsubprocess.Popen([sys.executable,'-I','-S','-c','import time; time.sleep(20)'])`ntime.sleep(20)")
if($Language -eq 'Lean'){
 $cases=Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot/lean-transport-samples.json" | ConvertFrom-Json
 $samples=@($cases.PSObject.Properties.Value)
}
$sha=[Security.Cryptography.SHA256]::Create()
try {$known=@($samples | ForEach-Object {[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($_))).Replace('-','').ToLowerInvariant()})} finally {$sha.Dispose()}
if($Digest -cnotin $known){throw 'Unapproved QA sample'}
$agent=(Resolve-Path "$PSScriptRoot/..").Path
$exe=(Resolve-Path "$agent/target/transport/release/sigmath-python-host.exe").Path
$runtime=if($Language -eq 'Lean'){(Resolve-Path "$env:USERPROFILE/.elan/toolchains/leanprover--lean4---v4.35.0/bin/lean.exe").Path}else{(Resolve-Path "$agent/target/python-managed/cpython-3.13.18-windows-x86_64-none/python.exe").Path}
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class OwnedReview {
 [DllImport("user32",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c,string t);
 [DllImport("user32")] public static extern uint GetWindowThreadProcessId(IntPtr w,out int pid);
 [DllImport("user32",CharSet=CharSet.Unicode)] public static extern int GetDlgItemText(IntPtr w,int id,StringBuilder b,int cap);
 [DllImport("user32")] public static extern IntPtr GetDlgItem(IntPtr w,int id);
 [DllImport("user32")] public static extern bool PostMessage(IntPtr w,int msg,IntPtr a,IntPtr b);
}
"@
function SameImage($actual,$expected){
 if(!$actual){return $false}
 return $actual.Replace('\\?\','').Replace('/','\') -eq $expected.Replace('\\?\','').Replace('/','\')
}
function Child($parent,$path) {
 $timer=[Diagnostics.Stopwatch]::StartNew()
 do {
  $found=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$parent" | Where-Object {SameImage $_.ExecutablePath $path})
  if($found.Count -eq 1){$p=[Diagnostics.Process]::GetProcessById($found[0].ProcessId);$null=$p.Handle;if(!(SameImage $p.Path $path)){throw 'Process identity changed'};return $p}
 }while($timer.Elapsed.TotalSeconds -lt 3)
 throw 'Expected process missing'
}
$hostProcess=Child $Bridge $exe
$title="Sigmath $Language review "+[char]0x2014+' '+$Request
$timer=[Diagnostics.Stopwatch]::StartNew()
do {
 $window=[OwnedReview]::FindWindow('SigmathManualPythonReview',$title)
 if($window -eq [IntPtr]::Zero){Start-Sleep -Milliseconds 25}
}while($window -eq [IntPtr]::Zero -and $timer.Elapsed.TotalSeconds -lt 8)
$ownerPid=0
if(!$window -or ![OwnedReview]::GetWindowThreadProcessId($window,[ref]$ownerPid) -or $ownerPid -ne $hostProcess.Id){throw 'Wrong review window'}
$text=[Text.StringBuilder]::new(1024)
$null=[OwnedReview]::GetDlgItemText($window,201,$text,1024)
if(!$text.ToString().Contains($Digest)){throw 'Wrong digest'}
if(@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$ownerPid" | Where-Object {SameImage $_.ExecutablePath $runtime}).Count){throw 'Python started before Run'}
$id=if($Action -eq 'deny'){102}else{101}
$button=[OwnedReview]::GetDlgItem($window,$id)
if(!$button -or ![OwnedReview]::PostMessage($button,245,0,0)){throw 'Click failed'}
if($Action -in 'cancelTree','deathTree'){
 $root=Child $ownerPid $runtime
 $leaf=Child $root.Id $runtime
 'tree-ready'
 if($Action -eq 'deathTree'){$hostProcess.Kill()}
 foreach($p in $root,$leaf){if(!$p.WaitForExit(4000)){throw 'Python process survived'};$p.Dispose()}
}
if($Action -eq 'watchLean'){
 $root=Child $ownerPid $runtime
 'lean-ready'
 if(!$root.WaitForExit(6000)){throw 'Lean process survived'}
 $root.Dispose()
}
$hostProcess.Dispose()
