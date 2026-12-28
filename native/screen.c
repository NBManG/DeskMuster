// Reads a QEMU screen straight from memory QEMU shares with this process, and sends it keys and the pointer.
// It speaks QEMU's own D-Bus display protocol (-display dbus,p2p=yes) over private AF_UNIX sockets: no TCP port,
// no video coding. QEMU calls UpdateMap each time the guest finishes drawing, so nothing is polled.
//
// Each report is copied at once, by the thread that hears it, into one of three frames that take turns: the guest needs
// many milliseconds to draw its next picture, so the copy is normally over before QEMU writes to that memory again,
// and when it may not be, that copy is not shown (see dirty). Copying
// later, when the page wants to draw, gave pictures put together from two frames.
//
//   s = open(qemuPid)              -> { id, main, listen }: two WSAPROTOCOL_INFOW buffers for that process
//   (hand `main` to QEMU by QMP get-win32-socket + add_client)
//   attach(id, wake, listen)       shakes hands and registers the listener on a thread of its own; wake() is called when something changed
//   take(id, arrayBuffer)          copies what changed: [x, y, w, h, count, width, height, alive], or null. alive: 1 yes, 0 over, 2 still connecting
//   cursor(id)                     -> null or { w, h, hx, hy, data, x, y, on }
//   key(id, qnum, down)  pointer(id, x, y)  button(id, n, down)  resize(id, w, h)  close(id)
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <afunix.h>
#include <stdint.h>
#ifndef CREATE_WAITABLE_TIMER_HIGH_RESOLUTION
#define CREATE_WAITABLE_TIMER_HIGH_RESOLUTION 2
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// ---- Node, looked up at run time so that the same file loads in node.exe and electron.exe -----------------------
#include "node_api.h"
#define NAPI_LIST(X) X(napi_create_function) X(napi_set_named_property) X(napi_get_cb_info) X(napi_get_value_uint32) \
  X(napi_get_value_int32) X(napi_get_value_bool) X(napi_get_arraybuffer_info) X(napi_create_uint32) X(napi_create_int32) \
  X(napi_create_object) X(napi_create_array_with_length) X(napi_set_element) X(napi_get_null) X(napi_create_buffer_copy) \
  X(napi_throw_error) X(napi_create_threadsafe_function) X(napi_call_threadsafe_function) X(napi_release_threadsafe_function) \
  X(napi_unref_threadsafe_function) X(napi_create_string_utf8)
#define X(f) static __typeof__(&f) p_##f;
NAPI_LIST(X)
#undef X

// ---- D-Bus messages ---------------------------------------------------------------------------------------------
// Lengths and places come from another program. Each is checked before it is used, in 64 bits, and a message that does not fit is left out.
enum { SIDE = 16384 };                              // no screen is wider or higher; keeps every width * 4 and width * height * 4 in range
typedef struct { uint8_t *p; size_t n, cap; } Buf;  // only for what this file sends, a few hundred bytes
static void need(Buf *b, size_t k) { if (k > b->cap - b->n) { b->cap = (b->n + k) * 2 + 256; b->p = realloc(b->p, b->cap); if (!b->p) abort(); } }
static void raw(Buf *b, const void *d, size_t k) { need(b, k); memcpy(b->p + b->n, d, k); b->n += k; }
static void pad(Buf *b, size_t a) { while (b->n % a) { uint8_t z = 0; raw(b, &z, 1); } }
static void u32(Buf *b, uint32_t v) { pad(b, 4); raw(b, &v, 4); }
static void u16(Buf *b, uint16_t v) { pad(b, 2); raw(b, &v, 2); }
static void u8(Buf *b, uint8_t v) { raw(b, &v, 1); }
static void str(Buf *b, const char *s) { u32(b, (uint32_t)strlen(s)); raw(b, s, strlen(s) + 1); }
static void sig(Buf *b, const char *s) { u8(b, (uint8_t)strlen(s)); raw(b, s, strlen(s) + 1); }
static void field(Buf *b, uint8_t code, const char *type, const char *s) {
  pad(b, 8); u8(b, code); sig(b, type);
  if (*type == 'g') sig(b, s); else str(b, s);
}

typedef struct Link { SOCKET s; uint32_t serial; CRITICAL_SECTION lock; } Link;
static int all_out(SOCKET s, const void *d, size_t n) {
  for (const char *p = d; n;) { int k = send(s, p, (int)(n > 1 << 20 ? 1 << 20 : n), 0); if (k <= 0) return 0; p += k; n -= k; }
  return 1;
}
static int all_in(SOCKET s, void *d, size_t n) {
  for (char *p = d; n;) { int k = recv(s, p, (int)(n > 1 << 20 ? 1 << 20 : n), 0); if (k <= 0) return 0; p += k; n -= k; }
  return 1;
}
// type 1 = call, 2 = reply. Calls that need no answer carry flag 1.
static int post(Link *l, int type, int flags, const char *path, const char *iface, const char *member, uint32_t reply, const char *sg, Buf *body) {
  Buf b = {0};
  EnterCriticalSection(&l->lock);
  uint8_t head[4] = { 'l', (uint8_t)type, (uint8_t)flags, 1 };
  raw(&b, head, 4); u32(&b, body ? (uint32_t)body->n : 0); u32(&b, ++l->serial);
  u32(&b, 0); size_t from = b.n;                    // length of the field array, filled in below
  if (path) field(&b, 1, "o", path);
  if (iface) field(&b, 2, "s", iface);
  if (member) field(&b, 3, "s", member);
  if (reply) { pad(&b, 8); u8(&b, 5); sig(&b, "u"); u32(&b, reply); }
  if (sg && *sg) field(&b, 8, "g", sg);
  uint32_t len = (uint32_t)(b.n - from); memcpy(b.p + 12, &len, 4);
  pad(&b, 8);
  if (body) raw(&b, body->p, body->n);
  int ok = all_out(l->s, b.p, b.n);
  LeaveCriticalSection(&l->lock);
  free(b.p); return ok;
}
typedef struct { uint8_t type, flags; uint32_t serial; char member[64], iface[96]; uint8_t *body; uint32_t n; size_t cap; uint32_t at; } Msg;
static int next(SOCKET s, Msg *m) {
  uint8_t h[16]; uint32_t fields;
  if (!all_in(s, h, 16) || h[0] != 'l') return 0;
  m->type = h[1]; m->flags = h[2]; memcpy(&m->n, h + 4, 4); memcpy(&m->serial, h + 8, 4); memcpy(&fields, h + 12, 4);
  if (fields > 65536 || m->n > 256u << 20) return 0;
  uint32_t space = (fields + 7) & ~7u; uint8_t *f = malloc(space + 8);
  if (!f || !all_in(s, f, space)) { free(f); return 0; }
  m->member[0] = m->iface[0] = 0;
  for (uint32_t i = 0; i + 4 < fields;) {           // struct of (byte code, variant)
    i = (i + 7) & ~7u; if (i + 4 >= fields) break;
    uint8_t code = f[i], sl = f[i + 1]; char t = f[i + 2]; i += 2 + sl + 1;
    if (i >= fields) break;
    if (t == 'g') { i += 1 + f[i] + 1; continue; }
    i = (i + 3) & ~3u; if (i + 4 > fields) break;
    uint32_t v; memcpy(&v, f + i, 4); i += 4;
    if (t == 's' || t == 'o') {
      if (v >= fields - i) break;                   // the text and the zero after it
      if (code == 3 && v < sizeof m->member) { memcpy(m->member, f + i, v); m->member[v] = 0; }
      if (code == 2 && v < sizeof m->iface) { memcpy(m->iface, f + i, v); m->iface[v] = 0; }
      i += v + 1;
    }
  }
  free(f);
  if (m->n > m->cap) { uint8_t *p = realloc(m->body, m->n); if (!p) return 0; m->body = p; m->cap = m->n; }
  m->at = 0;
  return !m->n || all_in(s, m->body, m->n);
}
// `at` moves on by at most eight a time and stops at the end, so it cannot wrap round.
static int left(Msg *m, uint32_t align, uint32_t k) { m->at = (m->at + align - 1) & ~(align - 1); if (m->at + k <= m->n) return 1; m->at = m->n; return 0; }
static uint32_t g32(Msg *m) { uint32_t v = 0; if (left(m, 4, 4)) { memcpy(&v, m->body + m->at, 4); m->at += 4; } return v; }
static uint64_t g64(Msg *m) { uint64_t v = 0; if (left(m, 8, 8)) { memcpy(&v, m->body + m->at, 8); m->at += 8; } return v; }
static int holds(Msg *m, uint32_t n) { return n <= m->n - m->at; }   // n bytes from here on

// ---- One screen -------------------------------------------------------------------------------------------------
typedef struct { int x0, y0, x1, y1; } Box;
typedef struct { uint8_t *p; Box old; } Frame;        // old: what this frame still misses
typedef struct {
  Link main, lis; SOCKET give_main, give_lis; HANDLE t1, t2; volatile LONG alive;
  CRITICAL_SECTION lock;                            // guards everything below
  uint8_t *view, *own; const uint8_t *px; uint32_t w, h, stride;
  Box fresh; int asleep; uint32_t count;            // fresh: what the page has not fetched yet
  Box held; double due, since; double cost;          // held: copied but not yet known to be whole
  volatile LONG pace; double copied; int owed; uint32_t doubts; double heard, beat, last; int late; // pace: at least so many ms between copies (a small tile); owed: a change not copied yet
  Frame f[3]; int back, ready, front; CRITICAL_SECTION reading; // back: being written, front: being read by the page
  int cw, ch, hx, hy, mx, my, on, cnew; uint8_t *cur;
  napi_threadsafe_function wake; uint8_t *info; uint32_t ninfo;   // info: the listener's socket, for QEMU
  struct { double t, done; int x, y, w, h; } log[256]; uint32_t nlog;
} Screen;
static Screen *screens[16]; static volatile LONG burying;

static void poke(Screen *s) { if (s->asleep && s->wake) { s->asleep = 0; p_napi_call_threadsafe_function(s->wake, NULL, napi_tsfn_nonblocking); } }
static void grow(Box *b, int x, int y, int w, int h) {
  if (b->x1 <= b->x0) *b = (Box){ x, y, x + w, y + h };
  else { if (x < b->x0) b->x0 = x; if (y < b->y0) b->y0 = y; if (x + w > b->x1) b->x1 = x + w; if (y + h > b->y1) b->y1 = y + h; }
}
static void area(uint8_t *to, size_t tostride, const uint8_t *from, size_t fromstride, Box b) {
  size_t n = (size_t)(b.x1 - b.x0) * 4;
  if (n == tostride && n == fromstride) memcpy(to + b.y0 * n, from + b.y0 * n, (b.y1 - b.y0) * n);
  else for (int y = b.y0; y < b.y1; y++) memcpy(to + y * tostride + (size_t)b.x0 * 4, from + y * fromstride + (size_t)b.x0 * 4, n);
}
static double ms(void) { static LARGE_INTEGER f; LARGE_INTEGER n; if (!f.QuadPart) QueryPerformanceFrequency(&f); QueryPerformanceCounter(&n); return n.QuadPart * 1000. / f.QuadPart; }
// The rest of this section runs on the listening thread only.
// QEMU can be stopped by Windows in the middle of a write for longer than the quiet time. So before a picture is shown, some of
// its lines are compared with the shared memory once more. QEMU writes from the top down: when the upper lines are still the same
// and lower ones are not, that write had begun before the copy, or at least may have, and the picture has to wait for the next report.
static int doubtful(Screen *s) {
  Box b = s->held; Frame *f = &s->f[s->back]; int same = 0, N = 24;
  if (!s->px) return 0;
  for (int i = 0; i < N; i++) {
    int y = b.y0 + (int)((int64_t)(b.y1 - 1 - b.y0) * i / (N - 1));
    if (memcmp(f->p + ((size_t)y * s->w + b.x0) * 4, s->px + (size_t)y * s->stride + (size_t)b.x0 * 4, (size_t)(b.x1 - b.x0) * 4)) return same > 0;
    same++;
  }
  return 0;
}
static void publish(Screen *s) {
  Box b = s->held; s->held = (Box){0};
  EnterCriticalSection(&s->lock);
  int k = s->back; s->back = s->ready; s->ready = k;
  grow(&s->fresh, b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); s->count++; poke(s);
  LeaveCriticalSection(&s->lock);
}
static void dirty(Screen *s, int left, int top, int wide, int high) {
  if (wide <= 0 || high <= 0 || !s->px) return;
  int64_t x1 = (int64_t)left + wide, y1 = (int64_t)top + high;
  if (x1 > s->w) x1 = s->w;
  if (y1 > s->h) y1 = s->h;
  int x = left < 0 ? 0 : left, y = top < 0 ? 0 : top;
  if (x >= x1 || y >= y1) return;
  int w = (int)(x1 - x), h = (int)(y1 - y);
  for (int i = 0; i < 3; i++) grow(&s->f[i].old, x, y, w, h);
  double t = ms();
  // The machine does not wait for QEMU before it draws again. When QEMU gets to a picture late, it can read the start of the next one
  // with it, and nothing on this side can see that. So a picture that comes later than the beat waits longer: the whole one follows within one beat.
  if (t - s->heard > 4) {
    double gap = t - s->last; s->last = t; s->late = s->beat && gap > s->beat * 1.5 && gap < 120;
    if (gap < 120) s->beat = s->beat ? s->beat * .9 + gap * .1 : gap; else s->beat = 0;
  }
  s->heard = t;
  if (s->held.x1 <= s->held.x0 && t - s->copied < s->pace) { // (a held copy is always replaced: it may be torn)
    s->owed = 1; return; }
  s->copied = t; s->owed = 0; Frame *f = &s->f[s->back]; Box b = f->old;
  area(f->p, (size_t)s->w * 4, s->px, s->stride, f->old); f->old = (Box){0};
  double now = ms(), took = now - t;
  // QEMU reports a change after writing it. So if the next report comes sooner than one write takes, that write may
  // have run into this copy, and the picture is not shown: the next copy replaces it. Writing costs about what copying does.
  // The estimate has a ceiling: were it to grow with every hiccup, a busy screen would never find its pause.
  s->cost = s->cost * .9 + (took < 4 ? took : 4) * .1;
  double quiet = s->cost * 1.5 + 1.2; if (quiet > 4.5) quiet = 4.5;
  if (s->late) quiet = s->beat < 24 ? s->beat + 4 : 28; // long enough for the next one to arrive
  if (s->held.x1 <= s->held.x0) s->since = now;
  grow(&s->held, b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); s->due = now + quiet;
  if (now - s->since > 100) publish(s);             // a machine that never pauses must still be seen
}
static void settle(Screen *s, HANDLE timer) {       // shows a held picture once enough quiet time has passed
  while (s->held.x1 > s->held.x0 || s->owed) {
    fd_set r; struct timeval zero = {0}; FD_ZERO(&r); FD_SET(s->lis.s, &r);
    if (select(0, &r, NULL, NULL, &zero)) return;
    double now = ms();
    if (s->held.x1 > s->held.x0) { if (now >= s->due) { if (now - s->since < 100 && doubtful(s)) { s->doubts++; s->due = now + 2; continue; } publish(s); continue; } }
    else if (now - s->copied >= s->pace) { dirty(s, 0, 0, 1, 1); continue; } // the guest went quiet: fetch its last picture
    else if (s->copied + s->pace - now > 3) { double left = s->copied + s->pace - now - 18; struct timeval nap = { 0, left > 50 ? 50000 : left > 2 ? (long)(left * 1000) : 2000 }; FD_ZERO(&r); FD_SET(s->lis.s, &r); if (select(0, &r, NULL, NULL, &nap)) return; continue; }
    LARGE_INTEGER d; d.QuadPart = -3000;            // 0.3 ms
    if (!timer || !SetWaitableTimer(timer, &d, 0, NULL, NULL, FALSE)) Sleep(1); else WaitForSingleObject(timer, 5);
  }
}
static void surface(Screen *s, uint32_t w, uint32_t h, uint32_t stride) {
  EnterCriticalSection(&s->reading); EnterCriticalSection(&s->lock);
  if (w != s->w || h != s->h) for (int i = 0; i < 3; i++) { free(s->f[i].p); s->f[i].p = calloc((size_t)w * h, 4); s->f[i].old = (Box){0}; }
  if (!s->f[0].p || !s->f[1].p || !s->f[2].p) { w = h = 0; s->px = NULL; }   // no memory for it: nothing to show until the next one
  s->w = w; s->h = h; s->stride = stride; s->fresh = s->held = (Box){0}; s->copied = -1e9;
  LeaveCriticalSection(&s->lock); LeaveCriticalSection(&s->reading);
  dirty(s, 0, 0, w, h);
}

static DWORD WINAPI main_loop(void *arg);
static int greet(SOCKET s);
static void patience(Screen *s, DWORD ms) { setsockopt(s->main.s, SOL_SOCKET, SO_RCVTIMEO, (char *)&ms, sizeof ms); setsockopt(s->lis.s, SOL_SOCKET, SO_RCVTIMEO, (char *)&ms, sizeof ms); }
// QEMU answers when its main loop gets to it, which can take a while during the start. So this must not run on the page's thread.
static int hello(Screen *s) {
  patience(s, 8000);
  if (!greet(s->main.s)) return 0;
  Buf b = {0}; u32(&b, s->ninfo); raw(&b, s->info, s->ninfo);
  int ok = post(&s->main, 1, 0, "/org/qemu/Display1/Console_0", "org.qemu.Display1.Console", "RegisterListener", 0, "ay", &b); free(b.p);
  if (!ok || !greet(s->lis.s)) return 0;
  closesocket(s->give_lis); s->give_lis = INVALID_SOCKET;
  patience(s, 0); s->t2 = CreateThread(NULL, 0, main_loop, s, 0, NULL);
  return InterlockedCompareExchange(&s->alive, 1, 2) == 2;
}
static DWORD WINAPI listen_loop(void *arg) {
  Screen *s = arg; Msg m = {0};
  if (!hello(s)) { InterlockedExchange(&s->alive, 0); EnterCriticalSection(&s->lock); s->asleep = 1; poke(s); LeaveCriticalSection(&s->lock); return 0; }
  SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL);
  HANDLE timer = CreateWaitableTimerExW(NULL, NULL, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
  for (;;) {
    settle(s, timer);
    if (!next(s->lis.s, &m)) break;
    if (m.type != 1) continue;
    if (!strcmp(m.member, "UpdateMap")) { int x = g32(&m), y = g32(&m), w = g32(&m), h = g32(&m); int k = s->nlog & 255; s->log[k].t = ms(); s->log[k].x = x; s->log[k].y = y; s->log[k].w = w; s->log[k].h = h; dirty(s, x, y, w, h); s->log[k].done = ms(); s->nlog++; }
    else if (!strcmp(m.member, "ScanoutMap")) {
      HANDLE map = (HANDLE)(uintptr_t)g64(&m); uint32_t off = g32(&m), w = g32(&m), h = g32(&m), st = g32(&m);
      uint8_t *v = MapViewOfFile(map, FILE_MAP_READ, 0, 0, 0); MEMORY_BASIC_INFORMATION info;
      if (v) CloseHandle(map);                      // only what really is shared memory: any other number could name something of ours
      if (v && w && h && w <= SIDE && h <= SIDE && st >= w * 4 && VirtualQuery(v, &info, sizeof info) && info.RegionSize >= off + (uint64_t)st * h) {
        if (s->view) UnmapViewOfFile(s->view);
        free(s->own); s->own = NULL;
        s->view = v; s->px = v + off; surface(s, w, h, st);
      } else if (v) UnmapViewOfFile(v);
    } else if (!strcmp(m.member, "Scanout")) {      // before the guest's own driver takes over, QEMU sends plain pixels
      uint32_t w = g32(&m), h = g32(&m), st = g32(&m); g32(&m); uint32_t n = g32(&m);
      uint8_t *p = w && h && w <= SIDE && h <= SIDE && st >= w * 4 && holds(&m, n) && (uint64_t)st * h <= n ? malloc((size_t)st * h) : NULL;
      if (p) {
        if (s->view) { UnmapViewOfFile(s->view); s->view = NULL; }
        free(s->own); s->own = p; memcpy(s->own, m.body + m.at, (size_t)st * h);
        s->px = s->own; surface(s, w, h, st);
      }
    } else if (!strcmp(m.member, "Update")) {
      int x = g32(&m), y = g32(&m), w = g32(&m), h = g32(&m); uint32_t st = g32(&m); g32(&m); uint32_t n = g32(&m);
      if (s->own && s->px && x >= 0 && y >= 0 && w > 0 && h > 0 && (int64_t)x + w <= s->w && (int64_t)y + h <= s->h && holds(&m, n) && (uint64_t)st * (h - 1) + (uint64_t)w * 4 <= n) {
        for (int i = 0; i < h; i++) memcpy(s->own + (size_t)(y + i) * s->stride + x * 4, m.body + m.at + (size_t)i * st, w * 4);
        dirty(s, x, y, w, h);
      }
    } else if (!strcmp(m.member, "Disable")) {
      if (s->view) { UnmapViewOfFile(s->view); s->view = NULL; }
      free(s->own); s->own = NULL; s->px = NULL; s->owed = 0;
    } else if (!strcmp(m.member, "MouseSet")) { EnterCriticalSection(&s->lock); s->mx = g32(&m); s->my = g32(&m); s->on = g32(&m); s->cnew |= 1; poke(s); LeaveCriticalSection(&s->lock); }
    else if (!strcmp(m.member, "CursorDefine")) {
      int w = g32(&m), h = g32(&m), hx = g32(&m), hy = g32(&m); uint32_t n = g32(&m);
      if (w > 0 && h > 0 && w <= 512 && h <= 512 && holds(&m, n) && n >= (uint32_t)(w * h * 4)) {
        uint8_t *p = malloc(w * h * 4); if (!p) continue;
        memcpy(p, m.body + m.at, w * h * 4);
        EnterCriticalSection(&s->lock); free(s->cur); s->cur = p; s->cw = w; s->ch = h; s->hx = hx; s->hy = hy; s->cnew |= 2; poke(s); LeaveCriticalSection(&s->lock);
      }
    }
    if (m.flags & 1) continue;
    if (!strcmp(m.member, "GetAll") || !strcmp(m.member, "Get")) {
      // The one property that matters: this end can take shared memory.
      static const char ours[] = "org.qemu.Display1.Listener"; Buf b = {0}; m.at = 0; uint32_t n = g32(&m);
      int base = n == sizeof ours - 1 && holds(&m, sizeof ours) && !memcmp(m.body + m.at, ours, sizeof ours);
      u32(&b, 0); pad(&b, 8); size_t from = b.n;
      if (base) { str(&b, "Interfaces"); sig(&b, "as"); u32(&b, 0); size_t a = b.n;
        str(&b, "org.qemu.Display1.Listener.Win32.Map"); uint32_t k = (uint32_t)(b.n - a); memcpy(b.p + a - 4, &k, 4); }
      uint32_t k = (uint32_t)(b.n - from); memcpy(b.p, &k, 4);
      post(&s->lis, 2, 1, NULL, NULL, NULL, m.serial, "a{sv}", &b); free(b.p);
    } else post(&s->lis, 2, 1, NULL, NULL, NULL, m.serial, NULL, NULL);
  }
  free(m.body); if (timer) CloseHandle(timer);
  InterlockedExchange(&s->alive, 0);
  EnterCriticalSection(&s->lock); s->asleep = 1; poke(s); LeaveCriticalSection(&s->lock);
  return 0;
}
static DWORD WINAPI main_loop(void *arg) { Screen *s = arg; Msg m = {0}; while (next(s->main.s, &m)) if (m.type == 3) fprintf(stderr, "qemu: %.*s\n", m.n > 5 ? (int)(m.n - 5) : 0, m.n > 5 ? (char *)m.body + 4 : ""); free(m.body); return 0; }

static int greet(SOCKET s) {                        // QEMU's own Windows build allows anonymous peers: the socket was handed over privately
  char line[256]; int n = 0;
  if (!all_out(s, "\0AUTH ANONYMOUS\r\n", 17)) return 0;
  while (n < 255 && all_in(s, line + n, 1) && line[n++] != '\n');
  line[n] = 0;
  return !strncmp(line, "OK ", 3) && all_out(s, "BEGIN\r\n", 7);
}
static int pair(SOCKET out[2]) {
  static LONG seq; char dir[MAX_PATH]; struct sockaddr_un a = { .sun_family = AF_UNIX };
  GetTempPathA(sizeof dir, dir);
  snprintf(a.sun_path, sizeof a.sun_path, "%sdm-%lu-%ld-%llx", dir, GetCurrentProcessId(), InterlockedIncrement(&seq), GetTickCount64());
  SOCKET l = socket(AF_UNIX, SOCK_STREAM, 0); out[0] = socket(AF_UNIX, SOCK_STREAM, 0); out[1] = INVALID_SOCKET;
  int ok = !bind(l, (void *)&a, sizeof a) && !listen(l, 1) && !connect(out[0], (void *)&a, sizeof a) && (out[1] = accept(l, NULL, NULL)) != INVALID_SOCKET;
  closesocket(l); DeleteFileA(a.sun_path);
  return ok;
}

// ---- Functions for JavaScript -----------------------------------------------------------------------------------
#define ARGS(k) size_t argc = k; napi_value v[k]; p_napi_get_cb_info(env, cb, &argc, v, NULL, NULL)
static uint32_t U(napi_env env, napi_value v) { uint32_t n = 0; p_napi_get_value_uint32(env, v, &n); return n; }
static int32_t I(napi_env env, napi_value v) { int32_t n = 0; p_napi_get_value_int32(env, v, &n); return n; }
static bool B(napi_env env, napi_value v) { bool n = 0; p_napi_get_value_bool(env, v, &n); return n; }
static void put(napi_env env, napi_value o, const char *k, int32_t n) { napi_value v; p_napi_create_int32(env, n, &v); p_napi_set_named_property(env, o, k, v); }
static Screen *S(napi_env env, napi_value v) { uint32_t i = U(env, v); return i < 16 ? screens[i] : NULL; }
static napi_value fail(napi_env env, const char *what) { char t[160]; snprintf(t, sizeof t, "%s (%d/%lu)", what, WSAGetLastError(), GetLastError()); p_napi_throw_error(env, NULL, t); return NULL; }

static napi_value js_open(napi_env env, napi_callback_info cb) {
  ARGS(1); uint32_t i = 0; while (i < 16 && screens[i]) i++;
  if (i == 16) return fail(env, "too many screens");
  Screen *s = calloc(1, sizeof *s); if (!s) return fail(env, "no memory");
  SOCKET a[2], b[2]; WSAPROTOCOL_INFOW p1, p2; DWORD pid = U(env, v[0]);
  if (!pair(a) || !pair(b)) { free(s); return fail(env, "socket pair"); }
  if (WSADuplicateSocketW(a[1], pid, &p1) || WSADuplicateSocketW(b[1], pid, &p2)) { free(s); return fail(env, "duplicate socket"); }
  s->main.s = a[0]; s->give_main = a[1]; s->lis.s = b[0]; s->give_lis = b[1];
  InitializeCriticalSection(&s->lock); InitializeCriticalSection(&s->reading); s->ready = 1; s->front = 2;
  InitializeCriticalSection(&s->main.lock); InitializeCriticalSection(&s->lis.lock);
  screens[i] = s;
  napi_value o, x; p_napi_create_object(env, &o); put(env, o, "id", i);
  p_napi_create_buffer_copy(env, sizeof p1, &p1, NULL, &x); p_napi_set_named_property(env, o, "main", x);
  p_napi_create_buffer_copy(env, sizeof p2, &p2, NULL, &x); p_napi_set_named_property(env, o, "listen", x);
  return o;
}
static napi_value js_attach(napi_env env, napi_callback_info cb) {
  ARGS(3); Screen *s = S(env, v[0]); void *info; size_t n; napi_value name;
  if (!s || s->t1) return fail(env, "no such screen");
  if (p_napi_get_arraybuffer_info(env, v[2], &info, &n) != napi_ok || n != sizeof(WSAPROTOCOL_INFOW) || !(s->info = malloc(n))) return fail(env, "listener info");
  p_napi_create_string_utf8(env, "screen", NAPI_AUTO_LENGTH, &name);
  p_napi_create_threadsafe_function(env, v[1], NULL, name, 0, 1, NULL, NULL, NULL, NULL, &s->wake);
  p_napi_unref_threadsafe_function(env, s->wake);
  closesocket(s->give_main); s->give_main = INVALID_SOCKET; // QEMU has its own by now. The listener's it takes later, see hello()
  memcpy(s->info, info, n); s->ninfo = (uint32_t)n;
  s->alive = 2; s->asleep = 1;
  s->t1 = CreateThread(NULL, 0, listen_loop, s, 0, NULL);
  return NULL;
}
static napi_value js_take(napi_env env, napi_callback_info cb) {
  ARGS(2); Screen *s = S(env, v[0]); uint8_t *out; size_t n; napi_value r, x;
  p_napi_get_null(env, &r);
  if (!s || p_napi_get_arraybuffer_info(env, v[1], (void **)&out, &n) != napi_ok) return r;
  EnterCriticalSection(&s->reading); EnterCriticalSection(&s->lock);
  Box b = s->fresh; int64_t a[8] = { b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0, s->count, s->w, s->h, s->alive }; int copy = 0;
  if (b.x1 <= b.x0) s->asleep = 1;                  // nothing new: wake() will tell
  else if (n < (size_t)s->w * s->h * 4) a[2] = -1;  // the buffer is too small: allocate width*height*4 and call again
  else { int k = s->front; s->front = s->ready; s->ready = k; s->fresh = (Box){0}; s->count = 0; copy = 1; }
  LeaveCriticalSection(&s->lock);
  if (copy) area(out, (size_t)s->w * 4, s->f[s->front].p, (size_t)s->w * 4, b);
  LeaveCriticalSection(&s->reading);
  p_napi_create_array_with_length(env, 8, &r);
  for (int i = 0; i < 8; i++) { p_napi_create_int32(env, (int32_t)a[i], &x); p_napi_set_element(env, r, i, x); }
  return r;
}
static napi_value js_cursor(napi_env env, napi_callback_info cb) {
  ARGS(1); Screen *s = S(env, v[0]); napi_value r, x; p_napi_get_null(env, &r);
  if (!s) return r;
  EnterCriticalSection(&s->lock);
  if (s->cnew) {
    p_napi_create_object(env, &r); put(env, r, "x", s->mx); put(env, r, "y", s->my); put(env, r, "on", s->on);
    if (s->cnew & 2) { put(env, r, "w", s->cw); put(env, r, "h", s->ch); put(env, r, "hx", s->hx); put(env, r, "hy", s->hy);
      p_napi_create_buffer_copy(env, s->cw * s->ch * 4, s->cur, NULL, &x); p_napi_set_named_property(env, r, "data", x); }
    s->cnew = 0;
  }
  LeaveCriticalSection(&s->lock);
  return r;
}
static void call(Screen *s, const char *iface, const char *member, const char *sg, Buf *b) {
  if (s && s->alive == 1) post(&s->main, 1, 1, "/org/qemu/Display1/Console_0", iface, member, 0, sg, b);
  free(b->p);
}
static napi_value js_key(napi_env env, napi_callback_info cb) { ARGS(3); Buf b = {0}; u32(&b, U(env, v[1])); call(S(env, v[0]), "org.qemu.Display1.Keyboard", B(env, v[2]) ? "Press" : "Release", "u", &b); return NULL; }
static napi_value js_button(napi_env env, napi_callback_info cb) { ARGS(3); Buf b = {0}; u32(&b, U(env, v[1])); call(S(env, v[0]), "org.qemu.Display1.Mouse", B(env, v[2]) ? "Press" : "Release", "u", &b); return NULL; }
static napi_value js_pointer(napi_env env, napi_callback_info cb) { ARGS(3); Buf b = {0}; u32(&b, U(env, v[1])); u32(&b, U(env, v[2])); call(S(env, v[0]), "org.qemu.Display1.Mouse", "SetAbsPosition", "uu", &b); return NULL; }
static napi_value js_resize(napi_env env, napi_callback_info cb) {
  ARGS(3); Buf b = {0}; int w = I(env, v[1]), h = I(env, v[2]);
  if (w < 1 || h < 1 || w > SIDE || h > SIDE) return NULL;
  u16(&b, (uint16_t)(w * 254 / 960)); u16(&b, (uint16_t)(h * 254 / 960)); u32(&b, 0); u32(&b, 0); u32(&b, w); u32(&b, h);
  call(S(env, v[0]), "org.qemu.Display1.Console", "SetUIInfo", "qqiiuu", &b); return NULL;
}
// Runs on a thread of its own, because this can take a while and the page must not stand still meanwhile.
// shutdown() does not wake a thread that is already waiting in recv() here, so that wait is cancelled. Nothing is freed before both threads have ended.
static void ended(HANDLE t, Screen *s) {
  if (!t) return;
  while (WaitForSingleObject(t, 20) == WAIT_TIMEOUT) { CancelIoEx((HANDLE)s->main.s, NULL); CancelIoEx((HANDLE)s->lis.s, NULL); }
  CloseHandle(t);
}
static DWORD WINAPI bury(void *arg) {
  Screen *s = arg;
  ended(s->t1, s); ended(s->t2, s);                      // t1 makes t2, so t2 is known only once t1 has ended
  if (s->give_main != INVALID_SOCKET) closesocket(s->give_main);
  if (s->give_lis != INVALID_SOCKET) closesocket(s->give_lis);
  closesocket(s->main.s); closesocket(s->lis.s);
  if (s->view) UnmapViewOfFile(s->view);
  for (int k = 0; k < 3; k++) free(s->f[k].p);
  DeleteCriticalSection(&s->lock); DeleteCriticalSection(&s->reading); DeleteCriticalSection(&s->main.lock); DeleteCriticalSection(&s->lis.lock);
  free(s->info); free(s->own); free(s->cur); free(s); InterlockedDecrement(&burying);
  return 0;
}
static napi_value js_close(napi_env env, napi_callback_info cb) {
  ARGS(1); uint32_t i = U(env, v[0]); Screen *s = i < 16 ? screens[i] : NULL; if (!s) return NULL;
  screens[i] = NULL;
  EnterCriticalSection(&s->lock); napi_threadsafe_function wake = s->wake; s->wake = NULL; LeaveCriticalSection(&s->lock); // poke() looks at it under the same lock
  if (wake) p_napi_release_threadsafe_function(wake, napi_tsfn_release);
  shutdown(s->main.s, SD_BOTH); shutdown(s->lis.s, SD_BOTH);
  InterlockedIncrement(&burying); HANDLE t = CreateThread(NULL, 0, bury, s, 0, NULL);
  if (t) CloseHandle(t);                            // without a thread it is left as it is, rather than freed while in use
  return NULL;
}
// closing(): how many closed screens are still being cleaned up, for tests
static napi_value js_closing(napi_env env, napi_callback_info cb) { napi_value r; p_napi_create_int32(env, burying, &r); return r; }

// trace(id): the last 256 reports, for measurements
static napi_value js_trace(napi_env env, napi_callback_info cb) {
  ARGS(1); Screen *s = S(env, v[0]); napi_value r, x; if (!s) return NULL;
  p_napi_create_buffer_copy(env, sizeof s->log, s->log, NULL, &r); p_napi_create_uint32(env, s->nlog, &x); p_napi_set_named_property(env, r, "n", x); p_napi_create_uint32(env, s->doubts, &x); p_napi_set_named_property(env, r, "doubts", x); return r;
}
// pace(id, ms): copy at most once in so many milliseconds; 0 copies every picture
static napi_value js_pace(napi_env env, napi_callback_info cb) { ARGS(2); Screen *s = S(env, v[0]); if (s) InterlockedExchange(&s->pace, U(env, v[1])); return NULL; }
// leash(pid): Windows ends that process when this one is gone, however it goes.
static napi_value js_leash(napi_env env, napi_callback_info cb) {
  ARGS(1); static HANDLE job;
  if (!job) { JOBOBJECT_EXTENDED_LIMIT_INFORMATION l = {0}; l.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    job = CreateJobObjectW(NULL, NULL); SetInformationJobObject(job, JobObjectExtendedLimitInformation, &l, sizeof l); }
  HANDLE p = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, U(env, v[0]));
  int ok = p && AssignProcessToJobObject(job, p); if (p) CloseHandle(p);
  return ok ? NULL : fail(env, "leash");
}

__declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  HMODULE host = GetModuleHandleW(NULL); WSADATA d; WSAStartup(MAKEWORD(2, 2), &d);
#define X(f) p_##f = (void *)GetProcAddress(host, #f); if (!p_##f) return NULL;
  NAPI_LIST(X)
#undef X
  struct { const char *n; napi_callback f; } fs[] = { { "open", js_open }, { "attach", js_attach }, { "take", js_take }, { "cursor", js_cursor },
    { "key", js_key }, { "button", js_button }, { "pointer", js_pointer }, { "resize", js_resize }, { "close", js_close }, { "closing", js_closing }, { "leash", js_leash }, { "trace", js_trace }, { "pace", js_pace } };
  for (size_t i = 0; i < sizeof fs / sizeof *fs; i++) { napi_value f; p_napi_create_function(env, fs[i].n, NAPI_AUTO_LENGTH, fs[i].f, NULL, &f); p_napi_set_named_property(env, exports, fs[i].n, f); }
  return exports;
}
