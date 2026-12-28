# Run the install and uninstall checks on an idle Windows desktop.
# install.ps1 <installer> <log-directory>
param([string]$Setup, [string]$Keep)
$ErrorActionPreference = 'Stop'
$menu = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\DeskMuster.lnk"; $desk = [Environment]::GetFolderPath('Desktop') + '\DeskMuster.lnk'
$to = "$env:LOCALAPPDATA\Programs\DeskMuster"; $data = "$env:LOCALAPPDATA\DeskMuster"
$clsid = 'HKCU:\Software\Classes\CLSID\{6B0C2A53-3C0E-4B5E-9B57-2F1D7E8A4C16}'
$un = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$began = Get-Date; $script:bad = 0
function Check($name, $yes, $more = '') { if (-not $yes) { $script:bad++ }; $mark = if ($yes) { 'PASS' } else { 'FAIL' }; "$mark $name $more" }
function Ours { @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$to\", 'OrdinalIgnoreCase') }) }
function Entry { @(Get-ChildItem $un -EA SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'DeskMuster*' }) }
function Link($p) { if (Test-Path $p) { (New-Object -ComObject WScript.Shell).CreateShortcut($p).TargetPath } else { '' } }
function Until($what, $seconds) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { if (& $what) { return $true }; Start-Sleep -Milliseconds 100 }; return $false }
function Idle { [double](& "$PSScriptRoot\idle.ps1") }
function Install { $t = Get-Date; Start-Process $Setup '/S' -Wait; [int]((Get-Date) - $t).TotalSeconds }
function Remove-App($more) { Start-Process "$to\Uninstall DeskMuster.exe" "/S $more" -Wait; [void](Until { -not (Test-Path $to) -and -not (Entry) } 40) }
function Open($by) {
  $t = Get-Date; Start-Process $by
  $ok = Until { @(Ours | ForEach-Object { Get-Process -Id $_.ProcessId -EA SilentlyContinue } | Where-Object { $_.MainWindowHandle -ne 0 }).Count -gt 0 } 40
  if ($ok) { [math]::Round(((Get-Date) - $t).TotalSeconds, 1) } else { -1 }
}
if ((Idle) -lt 300) { 'Skipping installation while the computer is in use.'; exit 3 }
if ((Test-Path $menu) -or (Test-Path $desk) -or (Test-Path $to) -or (Test-Path $data) -or (Entry)) { 'Skipping installation because DeskMuster files or registry entries already exist.'; exit 4 }
New-Item -ItemType Directory -Force $Keep | Out-Null

$s = Install
Check 'Installer created the executable and uninstall entry' ((Test-Path "$to\DeskMuster.exe") -and @(Entry).Count -eq 1) "$s s"
"     Installed size $([math]::Round((Get-ChildItem $to -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)) MB, installer $([math]::Round((Get-Item $Setup).Length / 1MB)) MB"
Check 'Start menu and desktop shortcuts point to the installed app' ((Link $menu) -eq "$to\DeskMuster.exe" -and (Link $desk) -eq "$to\DeskMuster.exe")
Check 'QEMU, network and native display components are present' ((Test-Path "$to\resources\qemu\qemu-system-x86_64.exe") -and (Test-Path "$to\resources\net\quicksand-net.exe") -and (Test-Path "$to\resources\app.asar.unpacked\dist\native\screen.node") -and (Test-Path "$to\resources\app.asar.unpacked\dist\native\load.node") -and (Test-Path "$to\resources\qemu\LICENSES-libraries.txt"))
$v = & "$to\resources\qemu\qemu-system-x86_64.exe" --version | Select-Object -First 1
Check 'Bundled QEMU starts' ($v -match '11\.2\.0') $v
$first = Open $menu
Check 'First launch from the Start menu' ($first -gt 0) "$first s until window appeared"
Check 'The production backend starts' (Until { (Test-Path "$data\backend.json") -and (Test-Path "$data\deskmuster.db") } 15)
Start-Sleep 2
"     Processes: $(@(Ours).Count)"
# Without an image, the app should explain where to put it.
# The initial checks rule out an existing installation. Verify the window process start time as well.
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq "$to\DeskMuster.exe" -and $_.CreationDate -ge $began -and $_.CommandLine -notmatch 'main\.mjs|--type=' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 1
$env:ELECTRON_RUN_AS_NODE = '1'
$said = & "$to\DeskMuster.exe" "$PSScriptRoot\noimage.mjs" "$to\DeskMuster.exe" $data "$Keep\no-image.png" | Out-String
Remove-Item Env:ELECTRON_RUN_AS_NODE
Check 'Missing image message includes the destination directory' ($said -match 'DeskMuster\\images') $said.Trim()
Remove-App ''
Check 'Uninstalling a running app removes its files, processes, shortcuts and uninstall entry' (-not (Test-Path $to) -and @(Ours).Count -eq 0 -and -not (Test-Path $menu) -and -not (Test-Path $desk) -and -not (Entry))
Check 'Computer data and history survive uninstall' (Test-Path "$data\deskmuster.db")

$s = Install
$again = Open $menu
Check 'The app starts after reinstallation' ($again -gt 0) "$again s"
New-Item -Path $clsid -Force | Out-Null   # Simulate the registry entry created by a notification.
Remove-App '/DELETE-DATA'
Check 'Removing user data also clears the notification registry entry' (-not (Test-Path $to) -and -not (Test-Path $data) -and @(Ours).Count -eq 0 -and -not (Test-Path $menu) -and -not (Test-Path $clsid) -and -not (Entry))
exit $script:bad
