#!/usr/bin/env bash

set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $# != 2 ]]; then
  echo "Usage: bash tests/upgrade/run.sh <older-commit> <newer-commit>" >&2
  exit 2
fi
lab=$(mktemp -d /tmp/dm-cross-XXXXXXXX)
trap 'rm -rf -- "$lab"' EXIT
extract() {
  local rev
  rev=$(git rev-parse --verify --end-of-options "$2^{commit}")
  echo "$1 $rev"
  mkdir "$lab/$1"
  git archive "$rev" -- src tests/fake package.json | tar -x -C "$lab/$1"
  ln -s "$PWD/node_modules" "$lab/$1/node_modules"
}
extract first "$1"
extract second "$2"
cp tests/upgrade/check.mjs "$lab/"
node tests/upgrade/build.mjs "$lab"
for mode in quit window kill control rollback; do
  timeout 90 bwrap --unshare-net --unshare-pid --die-with-parent --ro-bind / / --tmpfs /tmp \
    --bind "$lab" "$lab" --proc /proc --dev /dev --chdir "$lab" --clearenv \
    --setenv HOME "$lab" --setenv PATH "$PATH" --setenv NODE_NO_WARNINGS 1 \
    "$(command -v node)" check.mjs "$mode"
done
