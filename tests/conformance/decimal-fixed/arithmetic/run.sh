#!/usr/bin/env sh
set -eu

# Exact same-scale Fixed addition/subtraction and scale-additive multiplication
# (#1252, RFC-0015). Every positive is compiled and run under strict C11 and
# ASan/UBSan. Refusals exit 1, write no C, and match their golden. Both halves
# of the pair must agree on outcome, emitted C, checkpoints, scope HIR, and a
# path-remapped rebuild.

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
CASES="$ROOT/tests/conformance/decimal-fixed/arithmetic"
CC=${CC:-cc}
WORK=${KOFUN_DECIMAL_FIXED_ARITHMETIC_WORK:-"$ROOT/build/decimal-fixed-arithmetic"}
. "$ROOT/bootstrap/stage2/build.sh"

fail() {
    printf '%s\n' "FAIL: $*" >&2
    exit 1
}

command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
command -v node >/dev/null 2>&1 || fail 'node is required for the pair check'
case $WORK in
    */decimal-fixed-arithmetic|*/decimal-fixed-arithmetic.*) ;;
    *) fail "work directory must end in decimal-fixed-arithmetic[.suffix]: $WORK" ;;
esac
rm -rf "$WORK"
mkdir -p "$WORK"

COMPILER="$WORK/kofun-stage2"
kofun_stage2_build "$ROOT" "$COMPILER"

for source in "$CASES"/*.kofun; do
    stem=$(basename "${source%.kofun}")
    output="$WORK/$stem.c"
    set +e
    "$COMPILER" --compile-outcome "$source" "$output" \
        "$WORK/$stem.ir" "$WORK/$stem.tokens" >"$WORK/$stem.actual" 2>"$WORK/$stem.internal"
    status=$?
    set -e
    test ! -s "$WORK/$stem.internal" || fail "$stem wrote internal stderr"
    if test -f "$CASES/$stem.stderr"; then
        test "$status" -eq 1 || fail "$stem exited $status instead of 1"
        test ! -e "$output" || fail "$stem emitted C"
        cmp "$CASES/$stem.stderr" "$WORK/$stem.actual" ||
            fail "$stem diagnostic differs from its golden"
        printf '%s\n' "PASS: refusal $stem"
        continue
    fi
    test -f "$CASES/$stem.stdout" || fail "$stem has neither a .stdout nor a .stderr golden"
    test "$status" -eq 0 || fail "$stem exited $status instead of 0"
    test -s "$output" || fail "$stem emitted no C"

    "$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
        -I"$ROOT/bootstrap/stage2" "$output" -o "$WORK/$stem"
    "$WORK/$stem" >"$WORK/$stem.stdout"
    cmp "$CASES/$stem.stdout" "$WORK/$stem.stdout" ||
        fail "the positive $stem observation changed"
    printf '%s\n' "PASS: positive $stem (strict C11)"

    "$CC" -std=c11 -O1 -g -fno-omit-frame-pointer \
        -fsanitize=address,undefined -fno-sanitize-recover=all \
        -I"$ROOT/bootstrap/stage2" "$output" -o "$WORK/$stem.sanitized"
    ASAN_OPTIONS=detect_leaks=1 "$WORK/$stem.sanitized" \
        >"$WORK/$stem.sanitized.stdout"
    cmp "$CASES/$stem.stdout" "$WORK/$stem.sanitized.stdout" ||
        fail "the sanitized positive $stem observation changed"
    printf '%s\n' "PASS: positive $stem (ASan/UBSan, no leaks)"
done

node "$ROOT/tests/conformance/decimal-fixed/carrier/pair.mjs" \
    "$COMPILER" "$WORK/pair" "$CASES"/*.kofun

printf '%s\n' \
    'PASS: exact same-scale Fixed arithmetic and scale-additive multiplication'
