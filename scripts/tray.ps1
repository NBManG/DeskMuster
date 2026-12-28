# tray.ps1 <pid> sends a click directly to the tray window without moving the pointer.
param([int]$Id)
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public class T {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(uint p);
  public static int Click(uint pid) { int n = 0; IntPtr h = IntPtr.Zero; AllowSetForegroundWindow(pid);
    while ((h = FindWindowEx(IntPtr.Zero, h, "Electron_NotifyIconHostWindow", null)) != IntPtr.Zero) { uint p; GetWindowThreadProcessId(h, out p); if (p == pid) { n++; for (int id = 1; id < 6; id++) PostMessage(h, 0x8001, (IntPtr)id, (IntPtr)0x201); } }
    return n; }
}
'@
"tray windows: $([T]::Click([uint32]$Id))"
