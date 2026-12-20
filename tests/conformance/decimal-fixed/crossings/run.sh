#!/usr/bin/env sh
set -eu

# #1664. Exercise every ownership crossing under strict C11 and ASan/UBSan.
# Pin the exact token span and surviving checkpoints for each refusal.

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
CASES="$ROOT/tests/conformance/decimal-fixed/crossings"
CC=${CC:-cc}
WORK=${KOFUN_DECIMAL_FIXED_CROSSINGS_WORK:-"$ROOT/build/decimal-fixed-crossings"}
. "$ROOT/bootstrap/stage2/build.sh"

fail() {
    printf '%s\n' "FAIL: $*" >&2
    exit 1
}

command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
command -v node >/dev/null 2>&1 || fail 'node is required for the pair check'
case $WORK in
    */decimal-fixed-crossings|*/decimal-fixed-crossings.*) ;;
    *) fail "work directory must end in decimal-fixed-crossings[.suffix]: $WORK" ;;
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
        case $stem in
            decimal_payload|decimal_record|fixed_payload|generic_record|const_record|nested_record|record_payload)
                test ! -e "$WORK/$stem.ir" && test ! -e "$WORK/$stem.tokens" ;;
            *) test -s "$WORK/$stem.ir" && test -s "$WORK/$stem.tokens" ;;
        esac || fail "$stem changed which checkpoints survive refusal"
        cmp "$CASES/$stem.stderr" "$WORK/$stem.actual" ||
            fail "$stem diagnostic differs from its golden"
        printf '%s\n' "PASS: refusal $stem"
        continue
    fi
    test -f "$CASES/$stem.stdout" || fail "$stem has neither a .stdout nor a .stderr golden"
    test "$status" -eq 0 || fail "$stem exited $status instead of 0"
    test -s "$output" || fail "$stem emitted no C"

    case $stem in
        borrow_match)
            grep -Fq '.payload;' "$output" || fail 'match did not borrow the in-place payload'
            if grep -Eq ' = kofun_fixed_clone__[0-9]+\(' "$output"; then
                fail 'borrowing a payload cloned it'
            fi ;;
    esac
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

# Refuse every allocation in the generated clone wrapper while its input
# remains live. The first successful run terminates the sweep.
for mode in strict sanitized; do
    set -- -O2
    if test "$mode" = sanitized; then
        set -- -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all
    fi
    "$CC" -std=c11 -Wall -Wextra -Werror -pedantic "$@" \
        -I"$ROOT/bootstrap/stage2" -I"$WORK" "$CASES/clone_seam.c" -o "$WORK/seam.$mode"
    ASAN_OPTIONS=detect_leaks=1 "$WORK/seam.$mode" || fail "clone refusal sweep failed ($mode)"
done

node "$ROOT/tests/conformance/decimal-fixed/carrier/pair.mjs" \
    "$COMPILER" "$WORK/pair" "$CASES"/*.kofun

printf '%s\n' 'PASS: Fixed ownership crossings, borrowing match, clone D004 and refusals'
