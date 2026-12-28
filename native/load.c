// How much processor time one process has used so far, for the page that shows what this PC is doing.
//   cpu(pid) -> milliseconds since it started, user and kernel together, over all cores. null when it is gone.
// Kept apart from screen.node so that the part that draws the machines stays as it was measured.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include "node_api.h"
// Looked up at run time, so that the same file loads in node.exe and electron.exe.
#define NAPI_LIST(X) X(napi_create_function) X(napi_set_named_property) X(napi_get_cb_info) X(napi_get_value_uint32) X(napi_create_double) X(napi_get_null)
#define X(f) static __typeof__(&f) p_##f;
NAPI_LIST(X)
#undef X

static uint64_t ticks(FILETIME t) { return ((uint64_t)t.dwHighDateTime << 32) | t.dwLowDateTime; }
static napi_value js_cpu(napi_env env, napi_callback_info cb) {
  size_t n = 1; napi_value v[1], r; uint32_t pid = 0; FILETIME made, ended, kernel, user;
  p_napi_get_cb_info(env, cb, &n, v, NULL, NULL);
  if (n) p_napi_get_value_uint32(env, v[0], &pid);
  p_napi_get_null(env, &r);
  HANDLE p = pid ? OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) : NULL;
  if (p && GetProcessTimes(p, &made, &ended, &kernel, &user)) p_napi_create_double(env, (double)(ticks(kernel) + ticks(user)) / 1e4, &r);
  if (p) CloseHandle(p);
  return r;
}
__declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  HMODULE host = GetModuleHandleW(NULL); napi_value f;
#define X(f) p_##f = (void *)GetProcAddress(host, #f); if (!p_##f) return NULL;
  NAPI_LIST(X)
#undef X
  p_napi_create_function(env, "cpu", NAPI_AUTO_LENGTH, js_cpu, NULL, &f); p_napi_set_named_property(env, exports, "cpu", f);
  return exports;
}
