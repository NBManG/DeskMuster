// What the readings mean. No Windows calls here, so that every case can be tested on any computer: see decide_test.c.
#pragma once
typedef struct {
  int x64;            // the processor is an ordinary 64-bit Intel or AMD one (not ARM)
  int build;          // Windows build, 26200 for example
  int library;        // WinHvPlatform.dll is there: it comes with the feature "Windows Hypervisor Platform"
  int hypervisor;     // that library says the hypervisor runs
  int firmware;       // Windows says virtualization is switched on in the firmware. Means nothing while a hypervisor runs
  int ran;            // our own tiny machine really ran
  int memory;         // GB of memory, rounded
  int disk;           // GB free where the program keeps its data
} Facts;
typedef enum { GOOD, WRONG_PROCESSOR, OLD_WINDOWS, FIRMWARE_OFF, FEATURE_OFF, NOT_STARTED, NOT_RUNNING } Result;
typedef enum { LITTLE_MEMORY = 1, LITTLE_DISK = 2 } Notes;

// The tiny machine decides. The other readings only tell why it did not run, in the order in which the user has to put things right.
static inline Result decide(const Facts *f) {
  if (!f->x64) return WRONG_PROCESSOR;
  if (f->ran) return GOOD;
  if (f->build < 19041) return OLD_WINDOWS;
  if (!f->hypervisor && !f->firmware) return FIRMWARE_OFF;
  if (!f->library) return FEATURE_OFF;
  if (!f->hypervisor) return NOT_STARTED;
  return NOT_RUNNING;
}
static inline int notes(const Facts *f) { return (f->memory < 8 ? LITTLE_MEMORY : 0) | (f->disk < 20 ? LITTLE_DISK : 0); }
