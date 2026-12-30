#!/bin/sh
# The producer is already built by the KIF integration gate.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../../.." && pwd)
HERE="$ROOT/tests/conformance/modules/kif-generics-nominal-reader"
SRC="$ROOT/bootstrap/stage2"
WORK=$1
PRODUCER=$2
CC=${CC:-cc}
node "$HERE/controls.mjs" "$SRC/kif_nominal.c" "$WORK"
for opt in O0 O2
do
    for src in "$SRC/kif_v1.c" "$SRC/sha256.c" "$ROOT/unicode/kofun_unicode.c" "$HERE/driver.c"
    do
        "$CC" -std=c11 "-$opt" -Wall -Wextra -Werror -pedantic -I"$SRC" \
            -c "$src" -o "$WORK/${src##*/}.$opt.o"
    done
    for implementation in "$SRC/kif_nominal.c" "$WORK/ordinal.c" "$WORK/partial.c" "$WORK/package.c"
    do
        name=${implementation##*/}
        binary="$WORK/${name%.c}"
        if [ "$implementation" = "$SRC/kif_nominal.c" ]; then
            binary="$WORK/reader-$opt"
        elif [ "$opt" = O2 ]; then
            continue
        fi
        "$CC" -std=c11 "-$opt" -Wall -Wextra -Werror -pedantic -I"$SRC" \
            "$implementation" "$WORK/driver.c.$opt.o" "$WORK/kif_v1.c.$opt.o" \
            "$WORK/kofun_unicode.c.$opt.o" "$WORK/sha256.c.$opt.o" -o "$binary"
    done
done
node "$HERE/check.mjs" "$WORK" "$PRODUCER"
