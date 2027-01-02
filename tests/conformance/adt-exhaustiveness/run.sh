#!/usr/bin/env sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
CASES="$ROOT/tests/conformance/adt-exhaustiveness/fixtures"
CC=${CC:-cc}
WORK=${KOFUN_ADT_EXHAUSTIVENESS_WORK:-"$ROOT/build/adt-exhaustiveness"}
. "$ROOT/bootstrap/stage2/build.sh"

fail() {
    printf '%s\n' "FAIL: $*" >&2
    exit 1
}

command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
command -v node >/dev/null 2>&1 || fail 'node is required for the pair check'
case $WORK in
    */adt-exhaustiveness|*/adt-exhaustiveness.*) ;;
    *) fail "work directory must end in adt-exhaustiveness[.suffix]: $WORK" ;;
esac
rm -rf "$WORK"
mkdir -p "$WORK"

kofun_stage2_build "$ROOT" "$WORK/kofun-stage2"

# Flat concrete-enum matches through the ordinary compiler. A fixture with a
# .stderr golden is refused with exactly that diagnostic and writes no C; one
# with a .stdout golden compiles under strict C11 and prints it.
for source in "$CASES"/*.kofun; do
    stem=$(basename "${source%.kofun}")
    output="$WORK/$stem.c"
    status=0
    "$WORK/kofun-stage2" --compile-outcome "$source" "$output" \
        "$WORK/$stem.ir" "$WORK/$stem.tokens" \
        >"$WORK/$stem.actual" 2>"$WORK/$stem.internal" || status=$?
    test ! -s "$WORK/$stem.internal" || fail "$stem wrote internal stderr"
    if test -f "$CASES/$stem.stderr"; then
        test "$status" -eq 1 || fail "$stem exited $status instead of 1"
        test ! -e "$output" || fail "$stem emitted C"
        cmp "$CASES/$stem.stderr" "$WORK/$stem.actual" ||
            fail "$stem diagnostic differs from its golden"
    else
        test -f "$CASES/$stem.stdout" || fail "$stem has no golden"
        test "$status" -eq 0 || fail "$stem was refused"
        "$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
            "$output" -o "$WORK/$stem"
        "$WORK/$stem" >"$WORK/$stem.stdout" || fail "$stem did not run"
        cmp "$CASES/$stem.stdout" "$WORK/$stem.stdout" ||
            fail "$stem printed unexpected output"
    fi
done
node "$ROOT/tests/conformance/callable-purity/pair.mjs" "$WORK/kofun-stage2" \
    "$WORK/pair" "$CASES"/*.kofun

printf '%s\n' \
    'PASS: ordinary Stage 2 reports missing, guarded, redundant and mismatched flat enum matches, in both halves'
