#!/usr/bin/env bash
# Puts everything a virtual machine needs from us into a new folder: NOCA v0.0.2 with its hash-locked dependencies (opt/) and
# these files (guest/). Needs git and uv, no root:   guest/fetch.sh <folder>
# Then, inside the machine or while its image is built, as root:   bash <folder>/guest/install-vm.sh <desktop user>
set -euo pipefail
guest=$(cd "$(dirname "$0")" && pwd)
mkdir -p "${1:?folder}"; here=$(cd "$1" && pwd); cd "$here"
commit=0807956d52a0da2664259973ceb5d1e9122dd00f
mkdir -p vendor build opt
rm -rf guest; mkdir guest; find "$guest" -maxdepth 1 -type f ! -name "*.md" -exec cp {} guest/ \;
[ -d vendor/noca-src ] || git -c advice.detachedHead=false clone -q --depth 1 --branch v0.0.2 https://github.com/NVIDIA/NOCA vendor/noca-src
[ "$(git -C vendor/noca-src rev-parse HEAD)" = "$commit" ] || { echo 'NOCA commit differs from the pinned one'; exit 1; }
src=$here/vendor/noca-src
cd build
uv export --quiet --project "$src/agent" --frozen --no-dev --no-emit-project --format requirements-txt -o agent.lock.txt
# These publish no wheel; their source archives are still checked against the locked hashes.
sdist=(); for p in emoji mouseinfo pyautogui pygetwindow pymsgbox pyrect pyscreeze pytweening python3-xlib; do sdist+=(--no-binary "$p"); done
# Both distributions use the same locks. Resolve once per ABI before sharing any files.
awk '/^[a-zA-Z0-9]/ {on = /^python-xlib==/} on' "$src/controllers/requirements-test.lock" > xlib.txt
resolve() {
  local dest=$1 version=$2 platform=$3
  local pip=(uv pip install --quiet --require-hashes --only-binary :all: "${sdist[@]}" --python-version "$version"
             --python-platform "$platform" --link-mode copy)
  "${pip[@]}" --target "$dest/agent-site" -r agent.lock.txt
  "${pip[@]}" --target "$dest/ctl-site" -r "$src/controllers/requirements-test.lock"
  # python3-xlib also writes Xlib/. The computer controller needs python-xlib 0.33 to win on both targets.
  "${pip[@]}" --target "$dest/ctl-site" --no-deps --reinstall -r xlib.txt
  grep -q '^__version__ = (0, 33)' "$dest/ctl-site/Xlib/__init__.py" || { echo 'The wrong Xlib was installed'; exit 1; }
  # Services import modules directly. CLI wrappers contain the local Python path.
  rm -rf "$dest/agent-site/bin" "$dest/ctl-site/bin"
  # PostHog includes an upstream test suite with mock API credentials.
  rm -rf "$dest/ctl-site/posthog/test"
}
rm -rf "$here/opt/agent-site" "$here/opt/ctl-site" "$here/build/py312"
resolve "$here/opt" 3.13 x86_64-manylinux_2_40
resolve "$here/build/py312" 3.12 x86_64-manylinux_2_39
python3 -IB "$guest/build/dual.py" "$here/opt" "$here/build/py312"
# Not passed on: browser-use-sdk comes without the text of its licence, and PyMsgBox contradicts itself about its own.
# NOCA's browser_controller_linux.spec also excludes Playwright. services.py supplies system Chromium via CDP.
# Nothing that we start imports them. NOCA's lock file stays as it is. They go after the merge, so both Python versions lose them.
for p in browser_use_sdk pymsgbox playwright; do
  [ -d "$here/opt/ctl-site/$p" ] || { echo "$p is not where it was; look at the lock file"; exit 1; }
  rm -r "$here/opt/ctl-site/$p" "$here"/opt/ctl-site/"$p"-*.dist-info
done
[ -z "$(find "$here/opt" -maxdepth 2 \( -iname 'browser?use?sdk*' -o -iname 'pymsgbox*' \) -print -quit)" ] || { echo 'A package that must not be passed on is still there'; exit 1; }
rm -rf "$here/opt/noca_agent" "$here/opt/controllers"
mkdir -p "$here/opt/noca_agent"
cp -r "$src/agent/src/noca_agent" "$here/opt/noca_agent/"
cp -r "$src/controllers" "$here/opt/controllers"
find "$here/opt/controllers" -name tests -type d -prune -exec rm -rf {} +
cp "$src/LICENSE" "$src/NOTICE" "$here/opt/"
du -sh "$here"/opt/*
# Only the WebSocket library, for our approval check to ask the browser what a button says.
rm -rf "$here/opt/extra"; mkdir -p "$here/opt/extra"; cp -r "$here/opt/ctl-site/websockets" "$here/opt/extra/"
