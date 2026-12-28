// Plays QEMU to screen.c and sends it wrong lengths, sizes and places. native/test.sh builds it with checks for overflowing sums and runs it on Windows.
// Every allocation ends at a page that cannot be touched, so reading or writing one byte too far ends the program.
#include <winsock2.h>
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
static void *guarded(size_t n) {
  size_t room = (n + 16 + 4095) & ~(size_t)4095; uint8_t *p = VirtualAlloc(NULL, room + 4096, MEM_RESERVE, PAGE_NOACCESS);
  if (!p || !VirtualAlloc(p, room, MEM_COMMIT, PAGE_READWRITE)) return NULL;
  uint8_t *at = p + room - n; memcpy(at - 16, &p, 8); memcpy(at - 8, &n, 8); return at;  // exactly at the end, so not always aligned; x86 does not mind
}
static void guard_free(void *q) { if (q) { void *p; memcpy(&p, (uint8_t *)q - 16, 8); VirtualFree(p, 0, MEM_RELEASE); } }
static void *guard_calloc(size_t a, size_t b) { return guarded(a * b); }
static void *guard_realloc(void *q, size_t n) { void *p = guarded(n); if (p && q) { size_t was; memcpy(&was, (uint8_t *)q - 8, 8); memcpy(p, q, was < n ? was : n); } if (p) guard_free(q); return p; }
#define malloc guarded
#define calloc guard_calloc
#define realloc guard_realloc
#define free guard_free
#include "screen.c"

static uint32_t seed = 1; static uint32_t rnd(void) { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; return seed; }
// mostly ordinary numbers, often the ones that go wrong
static uint32_t odd(void) { static const uint32_t bad[] = { 0, 1, 4, 63, 64, 65, 255, 256, 16384, 16385, 0x3fffffff, 0x40000000, 0x40000001, 0x7fffffff, 0x80000000, 0x80000001, 0xfffffffc, 0xffffffff }; return rnd() % 3 ? bad[rnd() % (sizeof bad / sizeof *bad)] : rnd() % 80; }
static int sent(SOCKET s, const char *member, Buf *b) { Link l = {0}; l.s = s; InitializeCriticalSection(&l.lock); int ok = post(&l, 1, 1, "/x", "org.qemu.Display1.Listener", member, 0, "u", b); DeleteCriticalSection(&l.lock); free(b->p); return ok; }
static int shake(SOCKET s) { char c; char line[64]; int n = 0; while (all_in(s, &c, 1) && c != '\n') {} if (!all_out(s, "OK 0\r\n", 6)) return 0; while (n < 63 && all_in(s, &c, 1) && c != '\n') line[n++] = c; line[n] = 0; return !strncmp(line, "BEGIN", 5); }
static void map(SOCKET s, uint32_t size, uint32_t off, uint32_t w, uint32_t h, uint32_t st) {
  HANDLE m = CreateFileMappingW(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, 0, size, NULL); Buf b = {0}; uint64_t v = (uint64_t)(uintptr_t)m;
  raw(&b, &v, 8); u32(&b, off); u32(&b, w); u32(&b, h); u32(&b, st); u32(&b, 0); sent(s, "ScanoutMap", &b);
}
static Screen *begin(SOCKET qemu[2]) {
  SOCKET a[2], b[2]; Screen *s = calloc(1, sizeof *s); if (!pair(a) || !pair(b)) { puts("no sockets"); exit(2); }
  s->main.s = a[0]; s->lis.s = b[0]; s->give_main = s->give_lis = INVALID_SOCKET; qemu[0] = a[1]; qemu[1] = b[1];
  InitializeCriticalSection(&s->lock); InitializeCriticalSection(&s->reading); InitializeCriticalSection(&s->main.lock); InitializeCriticalSection(&s->lis.lock);
  s->ready = 1; s->front = 2; s->info = malloc(8); memset(s->info, 0, 8); s->ninfo = 8; s->alive = 2; s->asleep = 1;
  s->t1 = CreateThread(NULL, 0, listen_loop, s, 0, NULL);
  if (!shake(a[1]) || !shake(b[1])) { puts("no handshake"); exit(2); }
  return s;
}
static void end(Screen *s, SOCKET qemu[2]) { shutdown(qemu[0], SD_BOTH); shutdown(qemu[1], SD_BOTH); WaitForSingleObject(s->t1, 5000); if (s->t2) WaitForSingleObject(s->t2, 5000); closesocket(qemu[0]); closesocket(qemu[1]); }
static LONG WINAPI fell(EXCEPTION_POINTERS *e) { printf("CRASH %08lx, seed %u\n", e->ExceptionRecord->ExceptionCode, seed); fflush(stdout); ExitProcess(9); }

int main(int argc, char **argv) {
  WSADATA d; WSAStartup(MAKEWORD(2, 2), &d); SetUnhandledExceptionFilter(fell); SOCKET q[2]; int only = argc > 1 ? atoi(argv[1]) : 0; if (argc > 2) seed = (uint32_t)atoi(argv[2]);
#define PART(n, what) if (!only || only == n) { printf("%d %s\n", n, what); fflush(stdout);
#define DONE }
  PART(1, "an ordinary picture still arrives whole") Screen *s = begin(q); Buf b = {0}; uint32_t W = 64, H = 48; uint8_t *px = malloc(W * H * 4);
    for (uint32_t i = 0; i < W * H * 4; i++) px[i] = (uint8_t)(i * 7);
    u32(&b, W); u32(&b, H); u32(&b, W * 4); u32(&b, 0); u32(&b, W * H * 4); raw(&b, px, W * H * 4); sent(q[1], "Scanout", &b);
    for (int k = 0; k < 200 && !s->count; k++) Sleep(10);
    EnterCriticalSection(&s->lock); int good = s->count && s->w == W && s->h == H && !memcmp(s->f[s->ready].p, px, W * H * 4); LeaveCriticalSection(&s->lock);
    if (!good) { puts("the picture is wrong"); return 1; } end(s, q); DONE
  PART(2, "changes that reach far outside") Screen *s = begin(q); map(q[1], 64 * 64 * 4, 0, 64, 64, 256);
    for (int k = 0; k < 4000; k++) { Buf b = {0}; for (int i = 0; i < 4; i++) u32(&b, odd()); if (!sent(q[1], "UpdateMap", &b)) break; }
    Sleep(200); if (s->alive != 1) { puts("it hung up"); return 1; } end(s, q); DONE
  PART(3, "shared memory smaller than it says") Screen *s = begin(q);
    for (int k = 0; k < 3000; k++) { if (rnd() % 4) map(q[1], 65536, odd(), odd(), odd(), odd()); else map(q[1], 65536, 0, 64, 64, 256); Buf b = {0}; u32(&b, 0); u32(&b, 0); u32(&b, 64); u32(&b, 64); sent(q[1], "UpdateMap", &b); }
    Sleep(200); if (s->alive != 1) { puts("it hung up"); return 1; } end(s, q); DONE
  PART(4, "plain pixels, parts of them and pointers with wrong sizes") Screen *s = begin(q); static uint8_t some[65536];
    for (int k = 0; k < 6000; k++) { Buf b = {0}; uint32_t n = rnd() % 3 ? 64 * 64 * 4 : rnd() % 20000, says = rnd() % 4 ? n : odd(); int kind = rnd() % 5;
      if (kind == 0) { int fine = rnd() % 2; u32(&b, fine ? 64 : odd()); u32(&b, fine ? 64 : odd()); u32(&b, fine ? 256 : odd()); u32(&b, 0); }
      else if (kind < 4) { for (int i = 0; i < 4; i++) u32(&b, odd()); u32(&b, rnd() % 2 ? 256 : odd()); u32(&b, 0); }
      else for (int i = 0; i < 4; i++) u32(&b, rnd() % 2 ? 1 + rnd() % 64 : odd());
      u32(&b, says); raw(&b, some, n); if (!sent(q[1], kind == 0 ? "Scanout" : kind < 4 ? "Update" : "CursorDefine", &b)) break; }
    Sleep(200); if (s->alive != 1) { puts("it hung up"); return 1; } end(s, q); DONE
  PART(5, "messages cut short, and headers full of nonsense") static const char *names[] = { "UpdateMap", "ScanoutMap", "Scanout", "Update", "CursorDefine", "MouseSet", "Get", "GetAll", "Disable" };
    Screen *s = begin(q); for (int k = 0; k < 3000; k++) { Buf b = {0}; uint8_t z[40]; for (int i = 0; i < 40; i++) z[i] = (uint8_t)(rnd() % 3 ? 0 : rnd()); raw(&b, z, rnd() % 41); if (!sent(q[1], names[rnd() % 9], &b)) break; }
    Sleep(200); if (s->alive != 1) { puts("it hung up"); return 1; } end(s, q);
    SOCKET p[2]; if (!pair(p)) { printf("no sockets, %d\n", WSAGetLastError()); return 2; } Msg m = {0};
    for (int k = 0; k < 40000; k++) { static uint8_t h[16 + 512]; uint32_t n = 1 + rnd() % 200, none = 0; h[0] = 'l'; h[1] = 1; h[2] = 1; h[3] = 1; memcpy(h + 4, &none, 4); memcpy(h + 8, &k, 4); memcpy(h + 12, &n, 4);
      for (uint32_t i = 0; i < n + 7; i++) { static const char t[] = "gsou\1\2\3\0\xff\xf0"; h[16 + i] = rnd() % 3 ? (uint8_t)t[rnd() % 10] : (uint8_t)rnd(); }
      all_out(p[0], h, 16 + ((n + 7) & ~7u)); if (!next(p[1], &m)) { puts("a header stopped it"); return 1; } if (strlen(m.member) >= sizeof m.member || strlen(m.iface) >= sizeof m.iface) { puts("a name without an end"); return 1; } }
  DONE
  puts("all good"); return 0;
}
