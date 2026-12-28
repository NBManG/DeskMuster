# Working on DeskMuster

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [architecture guide](docs/architecture.md)
before changing a process boundary. Check the working tree first and keep unrelated edits intact.

- Keep UI copy in the locale files. Use English for code, comments, documentation and test names. Put Chinese test cases and recognition data under a path with a separate `zh` tag. Document any path the installer or guest requires in `scripts/privacy.mjs`.
- Use the shared contract for messages between processes. Keep scheduling, file writes and shutdown decisions in code. Treat model responses and guest content as untrusted.
- Use demo data or the fake backend for tests. Use a fresh data directory and an isolated display for UI checks. Never read a contributor's credentials, attach to a personal browser or stop unrelated processes.
- For a bug fix, add a regression test. Run the relevant checks in [development](docs/development.md) and report any checks you skipped.
- Keep the UI usable in both languages and with reduced motion. Avoid React updates for individual screen frames.
- Leave signing, publishing and use of paid services to an explicitly authorized maintainer.
