# Acceptance harness

This harness substitutes an output file or changes the instruction a guest receives
while leaving the captain's request intact. It runs outside the installer. For most
changes, use the [fake backend and unit tests](../../docs/development.md).

Build the harness with `node scripts/acceptance.mjs` from a clean checkout.
Use a matching build of the app and a fresh, isolated data directory. Real
providers may charge for these tests.

Set `DESKMUSTER_HOOKS` to the absolute path of a JSON array. A rule matches a
substring of the task text in `when`. Supply either `made` (guest filename to
absolute local path) or `other` (replacement instructions). A rule applies once.
Use an empty array to observe without replacing anything.

[The entry point](main.ts) starts the backend. [The hooks](hooks.ts) record matches
in `hooks.jsonl` and document reads under `reads/`. These files can contain full
task instructions, file contents and screenshots. Keep them outside the repository.
