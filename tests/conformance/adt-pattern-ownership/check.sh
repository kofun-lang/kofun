#!/bin/sh
# Typed ownership and the ordinary compiler must agree before lowering.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
HERE="$ROOT/tests/conformance/adt-pattern-ownership"
BUILD="$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}adt-pattern-ownership"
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
