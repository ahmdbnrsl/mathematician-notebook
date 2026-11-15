// Windows-only E2E terminal adapter. Starts only the fixed host (no shell).
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
public static class NotebookHostConsole {
 [StructLayout(LayoutKind.Sequential)] struct Coord {public short X,Y;}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Startup {
  public int cb; public string reserved,desktop,title; public int x,y,xsize,ysize,xcount,ycount,fill,flags;
  public short show,reservedCount; public IntPtr reservedBytes,input,output,error;
 }
 [StructLayout(LayoutKind.Sequential)] struct StartupEx {public Startup info;public IntPtr attributes;}
 [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {public IntPtr process,thread;public int pid,tid;}
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,IntPtr security,int size);
 [DllImport("kernel32.dll")] static extern int CreatePseudoConsole(Coord size,IntPtr input,IntPtr output,int flags,out IntPtr console);
 [DllImport("kernel32.dll")] static extern void ClosePseudoConsole(IntPtr console);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr result);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessW(string app,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string cwd,ref StartupEx startup,out ProcessInfo process);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(IntPtr h,byte[] buffer,int count,out int read,IntPtr overlapped);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(IntPtr h,byte[] buffer,int count,out int written,IntPtr overlapped);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h,out uint code);
 [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h,uint code);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
 [DllImport("kernel32.dll")] static extern bool SetStdHandle(int kind,IntPtr value);
 static void Check(bool ok){if(!ok)throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());}
 static void Close(ref IntPtr h){if(h!=IntPtr.Zero){CloseHandle(h);h=IntPtr.Zero;}}
 public static int Run(string binary) {
  IntPtr inputRead=IntPtr.Zero,inputWrite=IntPtr.Zero,outputRead=IntPtr.Zero,outputWrite=IntPtr.Zero,console=IntPtr.Zero,list=IntPtr.Zero;
  ProcessInfo process=new ProcessInfo();Thread reader=null;bool initialized=false;int overflow=0;
  try {
   Check(CreatePipe(out inputRead,out inputWrite,IntPtr.Zero,0));Check(CreatePipe(out outputRead,out outputWrite,IntPtr.Zero,0));
   int hr=CreatePseudoConsole(new Coord{X=200,Y=40},inputRead,outputWrite,0,out console);if(hr!=0)Marshal.ThrowExceptionForHR(hr);
   IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);list=Marshal.AllocHGlobal(size);
   Check(InitializeProcThreadAttributeList(list,1,0,ref size));initialized=true;
   Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20016),console,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
   var startup=new StartupEx();startup.info.cb=Marshal.SizeOf(typeof(StartupEx));startup.attributes=list;
   var originalIn=GetStdHandle(-10);var originalOut=GetStdHandle(-11);var originalErr=GetStdHandle(-12);
   SetStdHandle(-10,IntPtr.Zero);SetStdHandle(-11,IntPtr.Zero);SetStdHandle(-12,IntPtr.Zero);
   try { Check(CreateProcessW(binary,new StringBuilder("\""+binary+"\" --notebook-host"),IntPtr.Zero,IntPtr.Zero,false,0x80000,IntPtr.Zero,Path.GetDirectoryName(binary),ref startup,out process)); } finally {SetStdHandle(-10,originalIn);SetStdHandle(-11,originalOut);SetStdHandle(-12,originalErr);}
   Close(ref inputRead);Close(ref outputWrite);Close(ref process.thread);
   reader=new Thread(()=>{var bytes=new byte[4096];int count,total=0;while(ReadFile(outputRead,bytes,bytes.Length,out count,IntPtr.Zero)&&count>0){total+=count;if(total<=65536){Console.Out.Write(Encoding.UTF8.GetString(bytes,0,count));Console.Out.Flush();}else Interlocked.Exchange(ref overflow,1);}});reader.IsBackground=true;reader.Start();
   var writer=new Thread(()=>{try {string line;while((line=Console.ReadLine())!=null){if(!System.Text.RegularExpressions.Regex.IsMatch(line,@"\A(?:(?:approve|deny) [a-f0-9]{32}|revoke|stop)\z"))continue;var bytes=Encoding.UTF8.GetBytes(line+"\r");int written;if(!WriteFile(inputWrite,bytes,bytes.Length,out written,IntPtr.Zero)||written!=bytes.Length)break;if(line=="stop")return;}var stop=Encoding.UTF8.GetBytes("stop\r");int sent;WriteFile(inputWrite,stop,stop.Length,out sent,IntPtr.Zero);}catch(IOException){}});writer.IsBackground=true;writer.Start();
   // A crashed/hung test cannot leave this fixture host indefinitely running.
   if(WaitForSingleObject(process.process,300000)!=0)throw new Exception("Host console test deadline exceeded");
   uint code;Check(GetExitCodeProcess(process.process,out code));if(overflow!=0)throw new Exception("Console test output exceeded 64 KiB");return (int)code;
  } finally {
   if(process.process!=IntPtr.Zero && WaitForSingleObject(process.process,0)!=0){TerminateProcess(process.process,1);WaitForSingleObject(process.process,5000);}
   if(console!=IntPtr.Zero)ClosePseudoConsole(console);
   if(reader!=null)reader.Join(5000);
   Close(ref inputRead);Close(ref inputWrite);Close(ref outputRead);Close(ref outputWrite);Close(ref process.thread);Close(ref process.process);
   if(initialized)DeleteProcThreadAttributeList(list);if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);
  }
 }
}
