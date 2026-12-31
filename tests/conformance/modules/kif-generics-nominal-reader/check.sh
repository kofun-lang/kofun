#!/bin/sh
# The KIF integration gate builds the producer and the O2 reader.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../../.." && pwd)
HERE="$ROOT/tests/conformance/modules/kif-generics-nominal-reader"
SRC="$ROOT/bootstrap/stage2"
WORK=$1
PRODUCER=$2
CC=${CC:-cc}
node "$HERE/controls.mjs" "$SRC/kif_nominal.c" "$WORK"
node "$ROOT/tests/conformance/modules/kif-generics-function-templates/controls.mjs" "$SRC/kif_function.c" "$WORK"
for src in "$SRC/kif_v1.c" "$SRC/sha256.c" "$ROOT/unicode/kofun_unicode.c" \
    "$HERE/driver.c" "$SRC/kif_nominal.c" "$SRC/kif_function.c"
do
    "$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic -I"$SRC" \
        -c "$src" -o "$WORK/${src##*/}.o"
done
for name in reader-O0 ordinal partial package open-slot binder-map
do
    nominal="$WORK/kif_nominal.c.o"
    function_reader="$WORK/kif_function.c.o"
    case "$name" in
        ordinal|partial|package) nominal="$WORK/$name.c" ;;
        open-slot|binder-map) function_reader="$WORK/$name.c" ;;
    esac
    "$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic -I"$SRC" \
        "$nominal" "$function_reader" "$WORK/driver.c.o" "$WORK/kif_v1.c.o" \
        "$WORK/kofun_unicode.c.o" "$WORK/sha256.c.o" -o "$WORK/$name"
done
node "$HERE/check.mjs" "$WORK" "$PRODUCER"
