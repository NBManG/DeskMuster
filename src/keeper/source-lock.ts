/** Windows QEMU uses the local code page. Give long or non-ASCII paths a temporary ASCII alias.
 * Resolve the volume path from the locked handle to bypass drive letters and junctions. The alias is local to this login session.
 * A regular DefineDosDevice alias survives a crash. A temporary object disappears with the last handle. */
export const lockScript = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
if(!$p.StartsWith('\\?\')){
  $f=[IO.File]::Open($p,'Open','Read','Read')
  try{[Console]::WriteLine('ready');[Console]::ReadLine()|Out-Null}finally{$f.Dispose()}
  exit
}
try {
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public class LockedImage {
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
  public static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr sa,uint mode,uint flags,IntPtr tmpl);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
  static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder s,uint len,uint flags);
  [StructLayout(LayoutKind.Sequential)]
  struct UnicodeString {
    public ushort length,maximum;
    public IntPtr data;
    public UnicodeString(string s) {
      length=checked((ushort)(s.Length*2));
      maximum=checked((ushort)(length+2));
      data=Marshal.StringToHGlobalUni(s);
    }
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Attributes {
    public int size;
    public IntPtr root,name;
    public int flags;
    public IntPtr security,quality;
  }
  [DllImport("ntdll.dll")]
  static extern int NtCreateSymbolicLinkObject(out SafeFileHandle link,uint access,ref Attributes attr,ref UnicodeString path);

  public static SafeFileHandle Alias(SafeFileHandle file,string name) {
    var b=new StringBuilder(32768);
    uint n=GetFinalPathNameByHandle(file,b,32768,2); // VOLUME_NAME_NT
    if(n==0 || n>=32768) throw new Exception();
    var dest=new UnicodeString(b.ToString());
    var key=new UnicodeString(@"\??\"+name);
    var a=new Attributes{size=Marshal.SizeOf(typeof(Attributes)), name=Marshal.AllocHGlobal(Marshal.SizeOf(key)), flags=64};
    try {
      Marshal.StructureToPtr(key,a.name,false);
      SafeFileHandle link;
      if(NtCreateSymbolicLinkObject(out link,1,ref a,ref dest)!=0) throw new Exception();
      return link;
    } finally {
      Marshal.FreeHGlobal(key.data);
      Marshal.FreeHGlobal(dest.data);
      Marshal.FreeHGlobal(a.name);
    }
  }
}
'@
  $f=[LockedImage]::CreateFile($p,2147483648,1,[IntPtr]::Zero,3,0,[IntPtr]::Zero)
  if($f.IsInvalid){[Console]::WriteLine('busy');exit}
  try {
    $name='dm-image-'+[Guid]::NewGuid().ToString('N')
    $link=[LockedImage]::Alias($f,$name)
    try{[Console]::WriteLine($name);[Console]::ReadLine()|Out-Null}finally{$link.Dispose()}
  } finally {$f.Dispose()}
} catch {[Console]::WriteLine('path')}
`;
