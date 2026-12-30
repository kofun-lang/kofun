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
for src in "$SRC/kif_v1.c" "$SRC/sha256.c" "$ROOT/unicode/kofun_unicode.c" "$HERE/driver.c"
do
    "$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic -I"$SRC" \
        -c "$src" -o "$WORK/${src##*/}.o"
done
for implementation in "$SRC/kif_nominal.c" "$WORK/ordinal.c" "$WORK/partial.c" "$WORK/package.c"
do
    name=${implementation##*/}
    binary="$WORK/${name%.c}"
    if [ "$implementation" = "$SRC/kif_nominal.c" ]; then
        binary="$WORK/reader-O0"
    fi
    "$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic -I"$SRC" \
        "$implementation" "$WORK/driver.c.o" "$WORK/kif_v1.c.o" \
        "$WORK/kofun_unicode.c.o" "$WORK/sha256.c.o" -o "$binary"
done
node "$HERE/check.mjs" "$WORK" "$PRODUCER"
