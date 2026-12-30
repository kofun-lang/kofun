#!/bin/sh
# #1273. Both compilers must lower the same checked calls. Exercise the
# real adapters separately so every unsupported row has a refusal.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
HERE="$ROOT/tests/conformance/trait-dictionary-stage2"
. "$ROOT/bootstrap/stage2/build.sh"
BUILD="$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}trait-dictionary-stage2"
mkdir -p "$BUILD"
WORK=$(mktemp -d "$BUILD/run.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
export TMPDIR="$WORK"
kofun_stage2_build "$ROOT" "$WORK/seed-O2"
"${CC:-cc}" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$HERE/driver.c" -o "$WORK/seed-O0"
"${CC:-cc}" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$ROOT/bootstrap/stage2/traits_dictionary_c11.c" -o "$WORK/legacy"
node "$HERE/check.mjs" "$WORK"
export KOFUN_STAGE2_COMPILER="$WORK/seed-O2"
sh "$HERE/backends.sh" "$WORK"
