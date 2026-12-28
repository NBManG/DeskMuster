# shot <pid> <png> | hit <pid> | max <pid> | half <pid> | size <pid> <w> <h> | close <pid> | info <pid>
# Target only the specified window without moving the pointer.
param([string]$Do, [int]$Id, [string]$A, [string]$B)
Add-Type -ReferencedAssemblies System.Drawing @'
using System; using System.Text; using System.Drawing; using System.Runtime.InteropServices; using System.Collections.Generic;
public class W {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; }
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  public static IntPtr Find(uint pid) { IntPtr f = IntPtr.Zero; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var c = new StringBuilder(99); GetClassName(h, c, 99); var t = new StringBuilder(99); GetWindowText(h, t, 99); if (p == pid && c.ToString() == "Chrome_WidgetWin_1" && t.Length > 0) { f = h; if (IsWindowVisible(h)) return false; } return true; }, IntPtr.Zero); return f; }
  public static void Shot(IntPtr h, string file) { R r; GetWindowRect(h, out r); using (var b = new Bitmap(r.r - r.l, r.b - r.t)) { using (var g = Graphics.FromImage(b)) { var d = g.GetHdc(); PrintWindow(h, d, 2); g.ReleaseHdc(d); } b.Save(file); } }
  public static int Hit(IntPtr h, int x, int y) { return (int)SendMessage(h, 0x84, IntPtr.Zero, (IntPtr)((y << 16) | (x & 0xffff))); }
}
'@
[void][W]::SetThreadDpiAwarenessContext([IntPtr](-4))
$h = [W]::Find($Id)
if ($h -eq [IntPtr]::Zero) { 'no window'; exit 1 }
$r = New-Object W+R; [void][W]::GetWindowRect($h, [ref]$r)
switch ($Do) {
  'shot' { [W]::Shot($h, $A) }
  'hit' {
    # Sample the title bar every 12 pixels from the right. Hit codes 20, 9, 8, 2 and 1 mean close, maximize, minimize, caption and client.
    $s = @(); for ($x = $r.r - 20; $x -gt $r.l + 20; $x -= 12) { $s += [W]::Hit($h, $x, $r.t + 30) }; $s -join ' '
  }
  'max' { [void][W]::ShowWindow($h, 3) }
  'restore' { [void][W]::ShowWindow($h, 9) }
  'size' { [void][W]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, [int]$A, [int]$B, 0x14) }
  'close' { [void][W]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
}
Start-Sleep -Milliseconds 200
[void][W]::GetWindowRect($h, [ref]$r)
"visible=$([W]::IsWindowVisible($h)) max=$([W]::IsZoomed($h)) dpi=$([W]::GetDpiForWindow($h)) rect=$($r.l),$($r.t),$($r.r),$($r.b)"
