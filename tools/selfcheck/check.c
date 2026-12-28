// DeskMuster self-check: can this Windows run our virtual machines? One file, nothing to install, no administrator rights.
//   check.exe            a window            check.exe /text <file>     writes the same as UTF-8 and ends with the number of the result
// It only reads, and starts a machine of one memory page for a moment. "Open Windows features" and "Copy" do something only when pressed.
#include <windows.h>
#include <commctrl.h>
#include <shellapi.h>
#include <intrin.h>
#include <stdint.h>
#include <stdio.h>
#include <winhvplatform.h>
#include "decide.h"
#include "text-zh.h"

static Facts facts; static const wchar_t *stage = L"-"; static HRESULT code;
static wchar_t system_name[64] = L"Windows", processor[64] = L"?"; static int revision;

// One page at 0x1000, 16-bit code: mov al, 42; hlt. The processor starts there because we set its registers.
static int tiny_machine(HMODULE m) {
#define F(name) typeof(&name) p_##name = (void *)GetProcAddress(m, #name); if (!p_##name) { stage = L"" #name; code = HRESULT_FROM_WIN32(GetLastError()); return 0; }
  F(WHvGetCapability) F(WHvCreatePartition) F(WHvSetPartitionProperty) F(WHvSetupPartition) F(WHvDeletePartition)
  F(WHvMapGpaRange) F(WHvCreateVirtualProcessor) F(WHvDeleteVirtualProcessor) F(WHvRunVirtualProcessor) F(WHvGetVirtualProcessorRegisters) F(WHvSetVirtualProcessorRegisters)
#undef F
  WHV_CAPABILITY cap = {0}; UINT32 n = 0;
  stage = L"capability"; code = p_WHvGetCapability(WHvCapabilityCodeHypervisorPresent, &cap, sizeof cap, &n);
  facts.hypervisor = SUCCEEDED(code) && cap.HypervisorPresent;
  if (!facts.hypervisor) return 0;
  WHV_PARTITION_HANDLE part = NULL; int ran = 0, made = 0; uint8_t *page = NULL;
  UINT32 one = 1; WHV_RUN_VP_EXIT_CONTEXT out = {0}; WHV_REGISTER_NAME name = WHvX64RegisterRax; WHV_REGISTER_VALUE value = {0};
#define TRY(what, call) do { stage = L"" what; code = (call); if (FAILED(code)) goto end; } while (0)
  TRY("create", p_WHvCreatePartition(&part));
  TRY("processors", p_WHvSetPartitionProperty(part, WHvPartitionPropertyCodeProcessorCount, &one, sizeof one));
  TRY("setup", p_WHvSetupPartition(part));
  page = VirtualAlloc(NULL, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
  stage = L"memory"; code = E_OUTOFMEMORY; if (!page) goto end;
  memset(page, 0xF4, 4096); page[0] = 0xB0; page[1] = 42;
  TRY("map", p_WHvMapGpaRange(part, page, 0x1000, 4096, WHvMapGpaRangeFlagRead | WHvMapGpaRangeFlagExecute));
  TRY("processor", p_WHvCreateVirtualProcessor(part, 0, 0)); made = 1;
  WHV_REGISTER_NAME names[3] = { WHvX64RegisterCs, WHvX64RegisterRip, WHvX64RegisterRflags }; WHV_REGISTER_VALUE begin[3] = {0};
  begin[0].Segment.Limit = 0xFFFF; begin[0].Segment.Attributes = 0x9B; begin[1].Reg64 = 0x1000; begin[2].Reg64 = 2;
  TRY("registers", p_WHvSetVirtualProcessorRegisters(part, 0, names, 3, begin));
  TRY("run", p_WHvRunVirtualProcessor(part, 0, &out, sizeof out));
  stage = L"halt"; code = (HRESULT)out.ExitReason; if (out.ExitReason != WHvRunVpExitReasonX64Halt) goto end;
  TRY("read", p_WHvGetVirtualProcessorRegisters(part, 0, &name, 1, &value));
  stage = L"result"; ran = (value.Reg64 & 0xFF) == 42;
end:
  if (made) p_WHvDeleteVirtualProcessor(part, 0);
  if (part) p_WHvDeletePartition(part);
  if (page) VirtualFree(page, 0, MEM_RELEASE);
  return ran;
}
#define NT L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"
static void look(void) {
  USHORT process = 0, native = 0; IsWow64Process2(GetCurrentProcess(), &process, &native); facts.x64 = native == IMAGE_FILE_MACHINE_AMD64;
  RTL_OSVERSIONINFOW v = { sizeof v }; LONG (WINAPI *version)(void *) = (void *)GetProcAddress(GetModuleHandleW(L"ntdll"), "RtlGetVersion"); if (version) version(&v);
  facts.build = (int)v.dwBuildNumber;
  DWORD ubr = 0, n = sizeof ubr; RegGetValueW(HKEY_LOCAL_MACHINE, NT, L"UBR", RRF_RT_REG_DWORD, NULL, &ubr, &n); revision = (int)ubr;
  wchar_t edition[40] = L""; n = sizeof edition; RegGetValueW(HKEY_LOCAL_MACHINE, NT, L"EditionID", RRF_RT_REG_SZ, NULL, edition, &n);
  const wchar_t *known = !wcsncmp(edition, L"Core", 4) ? HOME_EDITION : !wcscmp(edition, L"Professional") ? PRO_EDITION : edition; // ProductName still says 10 on Windows 11
  swprintf(system_name, 64, L"Windows %d %ls", facts.build >= 22000 ? 11 : 10, known);
  n = sizeof processor; RegGetValueW(HKEY_LOCAL_MACHINE, L"HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0", L"ProcessorNameString", RRF_RT_REG_SZ, NULL, processor, &n);
  for (int k = (int)wcslen(processor) - 1; k >= 0 && processor[k] == L' '; k--) processor[k] = 0;
  facts.firmware = IsProcessorFeaturePresent(21); // PF_VIRT_FIRMWARE_ENABLED
  MEMORYSTATUSEX m = { sizeof m }; GlobalMemoryStatusEx(&m); facts.memory = (int)((m.ullTotalPhys + (1ull << 29)) >> 30);
  wchar_t place[MAX_PATH]; ULARGE_INTEGER left = {0}; if (ExpandEnvironmentStringsW(L"%LOCALAPPDATA%", place, MAX_PATH)) GetDiskFreeSpaceExW(place, &left, NULL, NULL);
  facts.disk = (int)(left.QuadPart >> 30);
  int regs[4]; __cpuid(regs, 1); facts.hypervisor = regs[2] < 0; // some hypervisor runs, even when our library is missing
  HMODULE lib = LoadLibraryExW(L"WinHvPlatform.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32); facts.library = lib != NULL;
  if (lib) facts.ran = tiny_machine(lib); else { stage = L"WinHvPlatform.dll"; code = HRESULT_FROM_WIN32(GetLastError()); }
}

static wchar_t body[3000], details[1200], all[4600]; static Result result;
static void compose(void) {
#ifdef PRETEND                                      // only to look at the other windows: PRETEND=4 sh build.sh <folder>
  Facts f[] = { facts, { 0, 26200 }, { 1, 18363 }, { 1, 26200, 1 }, { 1, 26200, 0, 0, 1 }, { 1, 26200, 1, 0, 1 }, { 1, 26200, 1, 1, 1 } }; facts = f[PRETEND]; facts.memory = 7; facts.disk = 12;
#endif
  result = decide(&facts); int also = notes(&facts); wchar_t tried[160], line[200];
  wcscpy(body, BODY[result]);
  if (also & LITTLE_MEMORY) { swprintf(line, 200, SMALL_MEMORY, facts.memory); wcscat(body, line); }
  if (also & LITTLE_DISK) { swprintf(line, 200, SMALL_DISK, facts.disk); wcscat(body, line); }
  swprintf(tried, 160, TRIED_BAD, stage, (unsigned long)code);
  swprintf(details, 1200, DETAILS, system_name, facts.build, revision, processor, facts.hypervisor || facts.firmware ? YES_ON : NO_OFF, facts.library ? THERE : MISSING,
    facts.hypervisor ? RUNS : DOES_NOT_RUN, facts.ran ? TRIED_GOOD : tried, facts.memory, facts.disk);
  swprintf(all, 4600, L"%ls\n\n%ls\n\n%ls\n", HEAD[result], body, details);
}
static void copy(HWND w) {
  size_t n = (wcslen(all) + 1) * sizeof *all; HGLOBAL g = GlobalAlloc(GMEM_MOVEABLE, n); if (!g) return;
  memcpy(GlobalLock(g), all, n); GlobalUnlock(g);
  if (OpenClipboard(w)) { EmptyClipboard(); if (SetClipboardData(CF_UNICODETEXT, g)) g = NULL; CloseClipboard(); }
  if (g) GlobalFree(g);
}
enum { FEATURES = 100, COPYING };
static HRESULT CALLBACK pressed(HWND w, UINT what, WPARAM id, LPARAM l, LONG_PTR r) {
  if (what != TDN_BUTTON_CLICKED || (id != FEATURES && id != COPYING)) return S_OK;
  if (id == COPYING) copy(w); else ShellExecuteW(w, L"open", L"optionalfeatures.exe", NULL, NULL, SW_SHOWNORMAL);
  return S_FALSE;                                   // the window stays
}
int WINAPI wWinMain(HINSTANCE self, HINSTANCE before, PWSTR line, int show) {
  look(); compose();
  int argc; wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (argc == 3 && !wcscmp(argv[1], L"/text")) {
    static char out[16000]; int n = WideCharToMultiByte(CP_UTF8, 0, all, -1, out, sizeof out, NULL, NULL); FILE *f = _wfopen(argv[2], L"wb");
    if (!f) return 99;
    fwrite(out, 1, n - 1, f); fclose(f); return result;
  }
  TASKDIALOG_BUTTON two[] = { { COPYING, COPY }, { FEATURES, OPEN_FEATURES } };
  TASKDIALOGCONFIG c = { .cbSize = sizeof c, .hInstance = self, .dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_EXPAND_FOOTER_AREA | TDF_SIZE_TO_CONTENT, .dwCommonButtons = TDCBF_CLOSE_BUTTON,
    .pszWindowTitle = TITLE, .pszMainIcon = result == GOOD ? TD_INFORMATION_ICON : TD_WARNING_ICON, .pszMainInstruction = HEAD[result], .pszContent = body,
    .cButtons = result == FEATURE_OFF ? 2 : 1, .pButtons = two, .nDefaultButton = result == FEATURE_OFF ? FEATURES : IDCLOSE,
    .pszExpandedInformation = details, .pszExpandedControlText = LESS, .pszCollapsedControlText = MORE, .pszFooter = PROMISE, .pfCallback = pressed };
  TaskDialogIndirect(&c, NULL, NULL, NULL); return result;
}
