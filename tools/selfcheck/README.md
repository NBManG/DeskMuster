# Windows virtualization check

The standalone check runs a tiny virtual machine to see whether Windows Hypervisor
Platform works. If it fails, the tool checks the CPU architecture, Windows version,
firmware and hypervisor settings. It reports low memory and disk space separately.

From the repository root, set `DL` to the directory that contains `zig/` and run
`sh tools/selfcheck/build.sh out/selfcheck`. The script tests the decision logic
before building the Windows executable.

Run `DeskMuster-check.exe` on Windows to see the result. Use
`DeskMuster-check.exe /text report.txt` for a text report and a result code.
Builds made with `PRETEND` show a simulated result and must stay out of releases.
