#!/bin/sh
# Ordinary compilation, projection identity and independent resource limits.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
HERE="$ROOT/tests/conformance/adt-usefulness-stage2"
. "$ROOT/bootstrap/stage2/build.sh"
BUILD="$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}adt-usefulness-stage2"
mkdir -p "$BUILD"
WORK=$(mktemp -d "$BUILD/run.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
export TMPDIR="$WORK"
kofun_stage2_build "$ROOT" "$WORK/seed-O2"
# Reuse the driver exposing Stage 2 Unicode validation to the hosted source.
"${CC:-cc}" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$ROOT/tests/concurrency/captures-direct/driver.c" -o "$WORK/seed-O0"
"${CC:-cc}" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    -DKOFUN_ADT_PATTERN_CELL_LIMIT=3 \
    "$ROOT/bootstrap/stage2/compiler.c" -o "$WORK/small"
node "$HERE/check.mjs" "$WORK"
