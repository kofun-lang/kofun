#!/bin/sh
# With --export, copy the checked corpus alongside check.mjs and instances.mjs
# on a target. Run: node check.mjs cases.json ./build ./kofun-stage2
set -eu

ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
CASES="$ROOT/tests/conformance/generic-functions-stage2"
. "$ROOT/bootstrap/stage2/build.sh"
BUILD="$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}generic-functions-stage2"
mkdir -p "$BUILD"
WORK=$(mktemp -d "$BUILD/run.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
export TMPDIR="$WORK"
CC=${CC:-cc}

if test "$#" -ne 0 && { test "$#" -ne 2 || test "$1" != --export; }; then
    echo 'usage: check.sh [--export CASES.json]' >&2
    exit 2
fi

kofun_stage2_build "$ROOT" "$WORK/seed-O2"
"$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$ROOT/bootstrap/stage2/compiler.c" -o "$WORK/seed-O0"
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
    "$ROOT/bootstrap/stage2/generics_frontend.c" -o "$WORK/oracle"
node "$CASES/cases.mjs" "$WORK" "$WORK/oracle"
node "$CASES/check.mjs" "$WORK/cases.json" "$WORK" "$WORK/seed-O0" "$WORK/seed-O2" --hosted
if test "$#" -eq 2; then cp "$WORK/cases.json" "$2"; fi
