# Development and testing

Use Node.js 24 with npm. For the full unit suite use Linux or WSL with Bash,
Python 3.11 or newer, GNU coreutils and the usual Debian command-line tools.
Some tests create short-lived executables, listen on loopback or inspect `/proc`.
The guest pack boot test uses `unshare -rm` to bind-mount `/usr` inside a
temporary root. [Ubuntu 24.04](https://documentation.ubuntu.com/release-notes/24.04/)
can block this through AppArmor. CI relaxes that restriction only on the
disposable GitHub-hosted runner. On a restricted workstation, run the test
in a disposable Linux VM that allows user and mount namespaces. Run
`bash image/tests/guest_pack.sh` to see the individual checks.
Use a Linux filesystem that permits execution. On Windows, type checking and
building work independently of the Linux tests.

## Start with the demo

```sh
npm ci
npm start
```

The first launch may download Electron. On Linux you need the shared libraries
for Electron, a display and fonts for the languages you're testing. To use a
private virtual display on a machine with Xvfb and xauth installed, run the following
from a Linux shell.

```sh
env -u DISPLAY -u WAYLAND_DISPLAY DESKMUSTER_DATA="$(mktemp -d)" \
  xvfb-run -a -s '-screen 0 1920x1200x24 -nolisten tcp' npm start
```

The window is on the virtual display. Quit the application when finished.
For a visible window use the ordinary `npm start` command on your desktop.

| Variable | Use |
| --- | --- |
| `DESKMUSTER_DATA` | An absolute, disposable directory for application data. Use a different directory for each backend. |
| `DESKMUSTER_BACKEND` | `demo` uses sample data. `fake` exercises the backend against test doubles. `real` controls VMs and can spend money. |
| `DESKMUSTER_LANGUAGE` | `en` or `zh` for a new development profile. |
| `DESKMUSTER_SCENE` | A starting point such as `idle`, `run`, `six` or `done`. See `Scene` in [the contract](../src/contract/index.ts). |
| `DESKMUSTER_SPEED` | Set to `0` to advance the demo clock explicitly in tests. |

## Checks

```sh
npm run verify
node scripts/privacy.mjs
```

`verify` runs type checking, lint, the unit tests with two workers and the build.
For a narrower check, run `npm test -- --maxWorkers=2 tests/unit/demo.test.ts`.
The build writes `dist/` and records the modules actually bundled in `out/bundled.json`.

CI runs these checks on Ubuntu, checks Python and shell syntax, and repeats type checking and the build on Windows.
None of them needs a model key, a guest image or a `vendor/` directory.
The privacy check scans files in the checkout or a clean source archive.
GitHub Actions uses the shared rules only. To flag extra local identifiers, store a JSON array of SHA-256 digests of lowercase names outside the checkout.
Use the path printed by `git rev-parse --git-path deskmuster-private-ids.json` or set `DESKMUSTER_PRIVACY_FILE` to a local path. Keep this file private. Short names can be guessed from a digest.

The script cannot tell whether a picture contains private information. Inspect every frame
of new media and use only invented data. After reviewing the content and metadata,
record the SHA-256 digest of each image in `scripts/reviewed-media.json`.

## Window tests

`npm run e2e` is separate. Use a disposable Linux session with Xvfb and no real credentials.
The suite starts Electron processes for independent app lifecycles, including crash and
restart cases. The fake backend supplies simulated computers, model responses and
credential storage. Do not point these tests at your regular app data.

```sh
env -u DISPLAY -u WAYLAND_DISPLAY xvfb-run -a \
  -s '-screen 0 3200x2000x24 -nolisten tcp' npm run e2e
```

For UI work, check both languages, keyboard navigation, reduced motion and the light
and dark themes. Keep the window responsive while screen frames arrive.

## Real machines and installers

Only the [packaging workflow](updates.md) needs the extra Windows binaries.
A real provider can charge for every request. Use an isolated Windows test account,
disposable files and a spending limit. See [guest tests](../guest/README.md),
[image builds](../image/README.md) and [the acceptance harness](../tests/acceptance/README.md).
