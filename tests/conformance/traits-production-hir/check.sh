#!/bin/sh
# Check both production sources against the independent traits frontend.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
HERE="$ROOT/tests/conformance/traits-production-hir"
. "$ROOT/bootstrap/stage2/build.sh"
BUILD="$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}traits-production-hir"
mkdir -p "$BUILD"
WORK=$(mktemp -d "$BUILD/run.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
export TMPDIR="$WORK"
kofun_stage2_build "$ROOT" "$WORK/seed-O2"
# This driver forwards every public command to the seed and also makes
# the native Unicode validator available to the hosted compiler.
"${CC:-cc}" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$ROOT/tests/concurrency/captures-direct/driver.c" -o "$WORK/seed-O0"
"${CC:-cc}" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$ROOT/bootstrap/stage2/traits_frontend.c" -o "$WORK/legacy"
"${CC:-cc}" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    -I"$ROOT/bootstrap/stage2" "$HERE/api-driver.c" -o "$WORK/api-driver"
node "$HERE/check.mjs" "$WORK"
