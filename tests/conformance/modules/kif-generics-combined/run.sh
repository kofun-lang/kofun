#!/usr/bin/env sh
# Verify a provider that checks nominal and direct-return function
# declarations together publishes one combined KIF v3 document.
set -eu

LC_ALL=C
export LC_ALL

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
HERE="$ROOT/tests/conformance/modules/kif-generics-combined"
WORK=${KOFUN_STAGE2_KIF_WORK:-"$ROOT/build/kif-generics-combined"}
CC=${CC:-cc}
PRODUCER="$WORK/kofun-stage2-kif"
READER_O0="$WORK/reader-O0"
READER_O2="$WORK/reader-O2"
LOGICAL_PATH=provider.kofun
. "$ROOT/bootstrap/stage2/semantic-objects.sh"

fail() {
    printf '%s\n' "FAIL: $*" >&2
    exit 1
}

case $WORK in
    */kif-generics-combined|*/kif-generics-combined.*) ;;
    *) fail "work directory must end in kif-generics-combined[.suffix]: $WORK" ;;
esac
command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
rm -rf "$WORK"
mkdir -p "$WORK"

kofun_stage2_semantic_inputs "$ROOT" library
kofun_stage2_semantic_common_inputs "$ROOT"
KOFUN_STAGE2_COMMON_LINK_ID=kif-generics-combined/producer \
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
    -DKOFUN_STAGE2_SEMANTIC_PRODUCER_LIBRARY \
    -I"$ROOT/bootstrap/stage2" \
    "$ROOT/bootstrap/stage2/stage2_kif_producer.c" \
    "$KOFUN_STAGE2_SEMANTIC_PRODUCER_INPUT" \
    "$KOFUN_STAGE2_SEMANTIC_EVENTS_INPUT" \
    "$KOFUN_STAGE2_COMMON_KIF_V1_INPUT" \
    "$KOFUN_STAGE2_COMMON_SHA256_INPUT" \
    -o "$PRODUCER"

# Build both optimisation levels of the combined reader; both must agree.
KOFUN_STAGE2_COMMON_LINK_ID=kif-generics-combined/reader-O0 \
"$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    -I"$ROOT/bootstrap/stage2" \
    "$HERE/driver.c" \
    "$ROOT/bootstrap/stage2/kif_nominal.c" \
    "$ROOT/bootstrap/stage2/kif_function.c" \
    "$KOFUN_STAGE2_COMMON_KIF_V1_INPUT" \
    "$KOFUN_STAGE2_COMMON_UNICODE_INPUT" \
    "$KOFUN_STAGE2_COMMON_SHA256_INPUT" \
    -o "$READER_O0"

KOFUN_STAGE2_COMMON_LINK_ID=kif-generics-combined/reader-O2 \
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
    -I"$ROOT/bootstrap/stage2" \
    "$HERE/driver.c" \
    "$ROOT/bootstrap/stage2/kif_nominal.c" \
    "$ROOT/bootstrap/stage2/kif_function.c" \
    "$KOFUN_STAGE2_COMMON_KIF_V1_INPUT" \
    "$KOFUN_STAGE2_COMMON_UNICODE_INPUT" \
    "$KOFUN_STAGE2_COMMON_SHA256_INPUT" \
    -o "$READER_O2"

node "$HERE/check.mjs" "$WORK" "$PRODUCER" "$READER_O0"
node "$HERE/check.mjs" "$WORK" "$PRODUCER" "$READER_O2"

printf '%s\n' \
    'PASS: mixed nominal and function provider publishes one combined KIF v3 document (O0/O2)'
