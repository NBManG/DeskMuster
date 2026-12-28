#include "decide.h"
#include <stdio.h>
int main(void) {
  Facts good = { 1, 26200, 1, 1, 1, 1, 32, 100 }; int bad = 0;
#define IS(what, change, want) do { Facts f = good; change; if (decide(&f) != want) { printf("wrong: %s\n", what); bad++; } } while (0)
  IS("all is well", (void)0, GOOD);
  IS("it ran, so an odd firmware reading does not matter", f.firmware = 0, GOOD);
  IS("ARM", f.x64 = 0; f.ran = 0, WRONG_PROCESSOR);
  IS("old Windows", f.build = 18363; f.ran = 0, OLD_WINDOWS);
  IS("switched off in the firmware", f.ran = f.hypervisor = f.firmware = 0, FIRMWARE_OFF);
  IS("both off: the firmware comes first", f.ran = f.hypervisor = f.firmware = f.library = 0, FIRMWARE_OFF);
  IS("only the feature is missing", f.ran = f.hypervisor = f.library = 0, FEATURE_OFF);
  IS("another feature runs the hypervisor, ours is missing", f.ran = f.library = 0; f.hypervisor = 1; f.firmware = 0, FEATURE_OFF);
  IS("the feature is there, the hypervisor does not start", f.ran = f.hypervisor = 0, NOT_STARTED);
  IS("everything there, but it does not run", f.ran = 0, NOT_RUNNING);
  Facts small = { 1, 26200, 1, 1, 1, 1, 7, 19 };
  if (notes(&small) != 3 || notes(&good) != 0) { printf("wrong: notes\n"); bad++; }
  if (bad) printf("%d wrong\n", bad); else printf("decide: all good\n");
  return bad != 0;
}
