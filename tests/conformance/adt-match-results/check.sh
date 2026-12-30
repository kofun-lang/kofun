#!/bin/sh
# Check the private result projection and the public compilation boundary.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
HERE="$ROOT/tests/conformance/adt-match-results"
BUILD="$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}adt-match-results"
mkdir -p "$BUILD"
WORK=$(mktemp -d "$BUILD/run.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
export TMPDIR="$WORK"
for opt in O0 O2
do
    "${CC:-cc}" -std=c11 "-$opt" -Wall -Wextra -Werror -pedantic \
        "$HERE/driver.c" -o "$WORK/seed-$opt"
done
node "$HERE/check.mjs" "$WORK"
