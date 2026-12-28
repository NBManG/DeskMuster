/** Pass values only through standard streams. Keep them out of arguments, environment variables, files and errors. */
import { spawn } from 'node:child_process';
import type { Secrets } from './index.ts';

const API = `$ErrorActionPreference='Stop'
Add-Type -Namespace DM -Name Cred -MemberDefinition @'
[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct C { public int Flags; public int Type; public string TargetName; public string Comment; public long LastWritten; public int Size; public IntPtr Blob; public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
[DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool CredReadW(string t,int k,int f,out IntPtr p);
[DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool CredWriteW(ref C c,int f);
[DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool CredDeleteW(string t,int k,int f);
[DllImport("advapi32.dll")] public static extern void CredFree(IntPtr p);
'@
`;
const GET = (name: string) => `${API}$p=[IntPtr]::Zero
if(-not [DM.Cred]::CredReadW('${name}',1,0,[ref]$p)){exit 3}
$c=[Runtime.InteropServices.Marshal]::PtrToStructure($p,[type][DM.Cred+C])
$b=New-Object byte[] $c.Size
if($c.Size){[Runtime.InteropServices.Marshal]::Copy($c.Blob,$b,0,$c.Size)}
[DM.Cred]::CredFree($p)
$o=[Console]::OpenStandardOutput();$o.Write($b,0,$b.Length);$o.Flush()`;
const SET = (name: string) => `${API}$m=New-Object IO.MemoryStream
[Console]::OpenStandardInput().CopyTo($m);$b=$m.ToArray()
$h=[Runtime.InteropServices.Marshal]::AllocHGlobal($b.Length)
try{[Runtime.InteropServices.Marshal]::Copy($b,0,$h,$b.Length)
$c=New-Object DM.Cred+C;$c.Type=1;$c.TargetName='${name}';$c.UserName='DeskMuster';$c.Persist=2;$c.Size=$b.Length;$c.Blob=$h
if(-not [DM.Cred]::CredWriteW([ref]$c,0)){exit 4}}finally{[Runtime.InteropServices.Marshal]::FreeHGlobal($h)}`;
const REMOVE = (name: string) => `${API}if(-not [DM.Cred]::CredDeleteW('${name}',1,0)){if([Runtime.InteropServices.Marshal]::GetLastWin32Error() -ne 1168){exit 4}}`;

export class WindowsSecrets implements Secrets {
  readonly #prefix: string;
  constructor(prefix = 'DeskMuster/') { this.#prefix = prefix; }

  static async borrow(name: string): Promise<string | null> { return new WindowsSecrets('').get(name).then((key) => key?.replace(/[\s\0\uFEFF\u200B]/g, '') || null); }

  async get(name: string): Promise<string | null> {
    const { code, out } = await run(GET(this.#full(name)));
    if (code === 3) return null;
    if (code !== 0) throw new Error('credential manager: read failed');
    try { return out.toString('utf8'); } finally { out.fill(0); }
  }
  async set(name: string, value: string): Promise<void> {
    // Windows limits a credential to 2560 bytes.
    if (!value || Buffer.byteLength(value) > 2000) throw new Error('credential manager: bad length');
    if ((await run(SET(this.#full(name)), value)).code !== 0) throw new Error('credential manager: write failed');
  }
  async remove(name: string): Promise<void> {
    if ((await run(REMOVE(this.#full(name)))).code !== 0) throw new Error('credential manager: remove failed');
  }
  #full(name: string): string {
    if (!/^[\w./-]{1,80}$/.test(name)) throw new Error('credential manager: bad name');
    return this.#prefix + name;
  }
}

function run(script: string, input = ''): Promise<{ code: number | null; out: Buffer }> {
  return new Promise((done, bad) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 30_000 });
    const out: Buffer[] = [];
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.on('error', () => bad(new Error('credential manager: no powershell')));
    child.on('close', (code) => done({ code, out: Buffer.concat(out) }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
