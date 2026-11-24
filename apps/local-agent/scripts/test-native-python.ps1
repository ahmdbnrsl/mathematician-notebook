# Interactive Windows desktop QA. Only fixed harmless samples and owned process handles.
$ErrorActionPreference='Stop'
$agent=(Resolve-Path "$PSScriptRoot/..").Path
$exe=(Resolve-Path "$agent/target/python-exec-build/release/sigmath-python-run.exe").Path
$root=[IO.Directory]::CreateDirectory("$agent/target/manual-python-input").FullName
$utf8=[Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PythonReviewQA {
    [DllImport("user32")] public static extern IntPtr GetDlgItem(IntPtr hwnd,int id);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern uint GetDlgItemText(IntPtr hwnd,int id,StringBuilder s,int cap);
    [DllImport("user32")] public static extern bool PostMessage(IntPtr hwnd,uint msg,IntPtr w,IntPtr l);
    public static string Text(IntPtr h,int id){var s=new StringBuilder(16384);GetDlgItemText(h,id,s,s.Capacity);return s.ToString();}
}
"@
function Check($pass,$message){if(!$pass){throw $message}}
function Until($check,$message,$seconds=10){
    $timer=[Diagnostics.Stopwatch]::StartNew()
    do{if(& $check){return};Start-Sleep -Milliseconds 25}while($timer.Elapsed.TotalSeconds -lt $seconds)
    throw $message
}
function Click($window,$id){
    $button=[PythonReviewQA]::GetDlgItem($window,$id)
    Check ($button -ne [IntPtr]::Zero -and [PythonReviewQA]::PostMessage($button,0xf5,0,0)) 'Native click failed'
}
function Watch-Child($parent,$runtime){
    $end=[Diagnostics.Stopwatch]::StartNew()
    do {
        $found=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$parent" | Where-Object {$_.ExecutablePath -eq $runtime})
        if($found.Count -eq 1){
            $p=[Diagnostics.Process]::GetProcessById($found[0].ProcessId)
            $null=$p.Handle
            Check (!$p.HasExited -and $p.Path -eq $runtime) 'Unexpected child identity'
            return $p
        }
    }while($end.Elapsed.TotalSeconds -lt 3)
    throw 'Pinned child not observed within its job deadline'
}
$runtime=(Resolve-Path "$agent/target/python-managed/cpython-3.13.18-windows-x86_64-none/python.exe").Path
function Case($label,$source,$expected,$action='run'){
    $name='qa-'+[Guid]::NewGuid().ToString('N')+'.py'
    $path=Join-Path $root $name
    $file=[IO.File]::Open($path,[IO.FileMode]::CreateNew)
    try{$bytes=$utf8.GetBytes($source);$file.Write($bytes,0,$bytes.Length)}finally{$file.Dispose()}
    $p=$null;$child=$null;$leaf=$null
    try {
        $spec=[Diagnostics.ProcessStartInfo]::new($exe,"--review $name")
        $spec.UseShellExecute=$false;$spec.CreateNoWindow=$true
        $spec.RedirectStandardOutput=$true;$spec.RedirectStandardError=$true
        if($action -eq 'launch-failure'){$spec.EnvironmentVariables['SystemRoot']=$env:SystemRoot+'\.'}
        $p=[Diagnostics.Process]::Start($spec)
        $output=$p.StandardOutput.ReadToEndAsync();$errors=$p.StandardError.ReadToEndAsync()
        Until {$p.Refresh();$p.MainWindowHandle -ne 0 -or $p.HasExited} 'Review unavailable'
        if($p.HasExited){throw "Review failed before display: $($output.Result)"}
        $window=$p.MainWindowHandle
        $sha=(Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
        Until {([PythonReviewQA]::Text($window,201)).Contains($sha)} 'Digest not displayed'
        Check ($p.MainWindowTitle -match '([a-f0-9]{32})$') 'Missing request ID'
        $request=$Matches[1]
        Check ([PythonReviewQA]::Text($window,203).Length -gt 0) 'Source not displayed'
        Check (@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.Id)" | Where-Object {$_.ExecutablePath -eq $runtime}).Count -eq 0) 'Dispatch before Run'
        if($action -eq 'change'){[IO.File]::WriteAllText($path,'print(999)',$utf8)}
        if($action -eq 'deny'){Click $window 102}else{Click $window 101}
        if($action -in 'cancel-tree','kill-host','root-exit'){
            $child=Watch-Child $p.Id $runtime
            $leaf=Watch-Child $child.Id $runtime
            if($action -eq 'cancel-tree'){Click $window 102}
            if($action -eq 'kill-host'){$p.Kill()}
        }
        Check ($p.WaitForExit(12000)) 'CLI failed to terminate'
        foreach($watch in $child,$leaf){if($watch){Check ($watch.WaitForExit(3000)) 'Retained child process survived'}}
        if($action -eq 'kill-host'){Write-Output "PASS $label (both retained process handles signalled)";return}
        Check ($errors.Result.Length -eq 0) 'Unexpected CLI diagnostic'
        $r=$output.Result | ConvertFrom-Json
        Check ($r.request_id -ceq $request -and $r.source_sha256 -ceq $sha -and $r.review_sha256 -cmatch '^[a-f0-9]{64}$') 'Result correlation failed'
        # The independent wall deadline can win before Windows delivers the job-time termination.
        if($label -eq 'cpu' -and $r.state -ceq 'timed_out'){
            Check ($r.execution_elapsed_ms -ge 5000 -and $r.exit_code -eq 3758096385) 'Unverified wall deadline on busy loop'
        }else{
            Check ($r.state -ceq $expected) "Unexpected state for $label ($($r.state), exit=$($r.exit_code), cpu_100ns=$($r.user_cpu_100ns), exec_ms=$($r.execution_elapsed_ms))"
        }
        if($action -in 'deny','change','launch-failure'){
            Check ($null -eq $r.process_id -and $null -eq $r.exit_code -and $null -eq $r.effective_limits) 'Rejected request dispatched'
        }else{
            Check ($r.cleanup_confirmed -and $r.pipes_closed -and $r.process_id -gt 0) 'Cleanup/pipe closure unconfirmed'
            Check ($r.effective_limits.job_memory_bytes -eq 134217728 -and $r.effective_limits.user_cpu_100ns -eq 20000000 -and $r.effective_limits.processes -eq 3 -and $r.effective_limits.kill_on_close) 'Effective limit mismatch'
        }
        switch($label){
            'sum'{Check ($r.stdout.encoding -eq 'utf-8' -and $r.stdout.data -cmatch '^30\r?\n\z' -and $r.exit_code -eq 0) 'Wrong CPython result'}
            'exception'{Check ($r.stderr.data.Contains('ValueError: fixed-test') -and $r.exit_code -ne 0) 'Exception missing'}
            'syntax'{Check ($r.stderr.data.Contains('SyntaxError') -and $r.exit_code -ne 0) 'Syntax error missing'}
            'flood'{Check ($r.stdout.data.Length -eq 65536) 'Wrong captured output size'}
            'binary'{Check ($r.stdout.encoding -eq 'hex' -and $r.stdout.data -ceq 'ff00') 'Binary output lost'}
        }
        $stdoutBytes=if($r.stdout.encoding -eq 'hex'){$r.stdout.data.Length/2}else{$utf8.GetByteCount([string]$r.stdout.data)}
        Write-Output "PASS $label state=$($r.state) exit=$($r.exit_code) exec_ms=$($r.execution_elapsed_ms) cpu_100ns=$($r.user_cpu_100ns) peak_bytes=$($r.peak_job_bytes) stdout_bytes=$stdoutBytes"
        if($label -eq 'sum'){Write-Output "Actual CPython stdout: $($r.stdout.data.TrimEnd())"}
    }finally{
        if($p){if(!$p.HasExited){$p.Kill();$null=$p.WaitForExit(3000)};$p.Dispose()}
        foreach($watch in $child,$leaf){if($watch){$watch.Dispose()}}
        Remove-Item -LiteralPath $path
    }
}
Case sum "a = 10`nb = 20`nprint(a + b)" completed
Case exception "raise ValueError('fixed-test')" python_error
Case syntax 'if :' python_error
Case timeout "import time`nwhile True: time.sleep(1)" timed_out
Case cpu 'while True: pass' cpu_limit
Case launchFailure 'print(30)' launch_failed launch-failure
Case flood "import sys`nsys.stdout.buffer.write(b'x'*200000)" output_limit
Case binary "import sys`nsys.stdout.buffer.write(bytes([255,0]))" completed
Case changed 'print(30)' source_changed change
Case denied 'print(30)' not_approved deny
$tree="import subprocess, sys, time`nsubprocess.Popen([sys.executable,'-I','-S','-c','import time; time.sleep(20)'])`n"
Case cancel ($tree+'time.sleep(20)') cancelled cancel-tree
Case orphan ($tree+'time.sleep(1.5)') completed root-exit
Case death ($tree+'time.sleep(20)') '' kill-host
