param([int]$Bridge,[ValidatePattern('^[a-f0-9]{32}$')][string]$Request,[ValidatePattern('^[a-f0-9]{64}$')][string]$Digest,[ValidateSet('run','deny','cancelTree','deathTree')][string]$Action)
$ErrorActionPreference='Stop'
$samples=@('print(10 + 20)',"raise ValueError('fixed-test')",'if :',"import time`nwhile True: time.sleep(1)","print('x'*200000)","import subprocess, sys, time`nsubprocess.Popen([sys.executable,'-I','-S','-c','import time; time.sleep(20)'])`ntime.sleep(20)")
$sha=[Security.Cryptography.SHA256]::Create()
try {$known=@($samples | ForEach-Object {[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($_))).Replace('-','').ToLowerInvariant()})} finally {$sha.Dispose()}
if($Digest -cnotin $known){throw 'Unapproved QA sample'}
$agent=(Resolve-Path "$PSScriptRoot/..").Path
$exe=(Resolve-Path "$agent/target/transport/release/sigmath-python-host.exe").Path
$runtime=(Resolve-Path "$agent/target/python-managed/cpython-3.13.18-windows-x86_64-none/python.exe").Path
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
function Child($parent,$path) {
 $timer=[Diagnostics.Stopwatch]::StartNew()
 do {
  $found=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$parent" | Where-Object ExecutablePath -eq $path)
  if($found.Count -eq 1){$p=[Diagnostics.Process]::GetProcessById($found[0].ProcessId);$null=$p.Handle;if($p.Path -ne $path){throw 'Process identity changed'};return $p}
 }while($timer.Elapsed.TotalSeconds -lt 3)
 throw 'Expected process missing'
}
$hostProcess=Child $Bridge $exe
$title='Sigmath Python review '+[char]0x2014+' '+$Request
$window=[OwnedReview]::FindWindow('SigmathManualPythonReview',$title)
$ownerPid=0
if(!$window -or ![OwnedReview]::GetWindowThreadProcessId($window,[ref]$ownerPid) -or $ownerPid -ne $hostProcess.Id){throw 'Wrong review window'}
$text=[Text.StringBuilder]::new(1024)
$null=[OwnedReview]::GetDlgItemText($window,201,$text,1024)
if(!$text.ToString().Contains($Digest)){throw 'Wrong digest'}
if(@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$ownerPid" | Where-Object ExecutablePath -eq $runtime).Count){throw 'Python started before Run'}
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
$hostProcess.Dispose()
