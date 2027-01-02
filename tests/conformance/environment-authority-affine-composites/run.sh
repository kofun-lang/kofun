#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/kofun-environment-composites.XXXXXXXX")
trap 'rm -rf "$work"' EXIT HUP INT TERM
. "$root/bootstrap/stage2/build.sh"
kofun_stage2_build "$root" "$work/seed"
export KOFUN_STAGE2_COMPILER="$work/seed" KOFUN_STAGE2_BUILD_DIR="$work/build"
node "$root/tests/conformance/environment-authority-affine-composites/check.mjs" "$work"
