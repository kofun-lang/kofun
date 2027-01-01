#!/bin/sh
# Seeded matches compared with an oracle that enumerates every value.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
HERE="$ROOT/tests/conformance/adt-match-seeded"
. "$ROOT/bootstrap/stage2/build.sh"
BUILD="$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}adt-match-seeded"
mkdir -p "$BUILD"
WORK=$(mktemp -d "$BUILD/run.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
export TMPDIR="$WORK"
kofun_stage2_build "$ROOT" "$WORK/seed"
# The hosted source validates Unicode through this driver.
"${CC:-cc}" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$ROOT/tests/concurrency/captures-direct/driver.c" -o "$WORK/validator"
node "$HERE/check.mjs" "$WORK" "$ROOT"
