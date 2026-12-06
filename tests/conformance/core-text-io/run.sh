#!/usr/bin/env sh
# #1801. A program the C11 Stage 2 backend compiles reads a file with
# `read_text`.
#
# The Core path's Text is 255 bytes, so the read is bounded by that carrier:
# a file at the bound is read whole, a file one byte over it is refused by
# name rather than truncated, and a path that cannot be opened is refused by
# name rather than answered with an empty Text. Three things are proved here,
# each one the issue named:
#
#   1. the read lowers to the `kofun_read_text` helper, the emitted C
#      compiles under `-std=c11 -O2 -Wall -Wextra -Werror -pedantic`, and the
#      program prints the file's length and its text;
#   2. the two refusals end the program with exit 1, print nothing, and
#      report exactly their registered runtime diagnostic (R042, R043), so
#      the bound is pinned rather than incidental;
#   3. both halves of the Stage 2 pair lower the surface identically: the
#      same outcome, the same emitted C, and the same scope HIR.
#
# The path a program reads is a `Text` literal in its source, so every
# program here runs from the directory that holds its inputs and names them
# relatively.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
CASES="$ROOT/tests/conformance/core-text-io"
WORK=${KOFUN_CORE_TEXT_IO_WORK:-"$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}core-text-io"}
CC=${CC:-cc}
. "$ROOT/bootstrap/stage2/build.sh"

fail() {
    printf '%s\n' "FAIL: core text io: $1" >&2
    exit 1
}

command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
command -v node >/dev/null 2>&1 || fail 'node is required for the pair check'
case $WORK in
    */core-text-io|*/core-text-io.*) ;;
    *) fail "work directory must end in core-text-io[.suffix]: $WORK" ;;
esac
rm -rf "$WORK"
mkdir -p "$WORK/inputs"

COMPILER="$WORK/kofun-stage2"
kofun_stage2_build "$ROOT" "$COMPILER"

# -------------------------------------------------------------- the inputs
#
# Sizes chosen at the edges the bound is stated in. `over_bound.txt` is the
# one that must fail, and both edge files are counted, so a `head` that came
# up short cannot turn a refusal proof into a success.
printf 'The quick brown fox jumps over the lazy dog' >"$WORK/inputs/message.txt"
head -c 256 /dev/zero | tr '\0' 'a' >"$WORK/inputs/over_bound.txt"
head -c 255 /dev/zero | tr '\0' 'b' >"$WORK/inputs/at_bound.txt"
rm -f "$WORK/inputs/missing.txt"
test "$(wc -c <"$WORK/inputs/message.txt" | tr -d ' ')" -eq 43 ||
    fail 'message.txt is not 43 bytes'
test "$(wc -c <"$WORK/inputs/over_bound.txt" | tr -d ' ')" -eq 256 ||
    fail 'over_bound.txt is not 256 bytes'
test "$(wc -c <"$WORK/inputs/at_bound.txt" | tr -d ' ')" -eq 255 ||
    fail 'at_bound.txt is not 255 bytes'

# -------------------------------------------------------------- the build
#
# `--compile-outcome` writes the C only on success, so a positive program
# that refused fails here rather than at the run.
build() {
    program=$1
    source=$2
    "$COMPILER" --compile-outcome \
        "$source" "$program.c" "$program.ir" "$program.tokens" \
        >"$program.build.stdout" 2>"$program.build.stderr" ||
        fail "$(basename "$source") did not compile: $(head -n 1 "$program.build.stdout")"
    test ! -s "$program.build.stderr" ||
        fail "$(basename "$source") wrote internal stderr"
    "$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
        "$program.c" -o "$program" 2>"$program.cc" ||
        fail "$(basename "$source") emitted C that does not compile: $(head -n 1 "$program.cc")"
}

# The emitted C names the helper, so the proof is the emitted code and not
# only what the program prints.
build "$WORK/read_message" "$CASES/read_message.kofun"
grep -q 'kofun_read_text' "$WORK/read_message.c" ||
    fail 'the emitted C does not name the read helper'

# -------------------------------------------------------------- the read
#
# The program runs where its input is, so the path in the source is the name
# of the file the gate supplied.
(cd "$WORK/inputs" && "$WORK/read_message" \
    >"$WORK/read_message.stdout" 2>"$WORK/read_message.stderr") ||
    fail "the read program exited $? instead of 0"
test ! -s "$WORK/read_message.stderr" ||
    fail 'the read program wrote to stderr'
test "$(cat "$WORK/read_message.stdout")" = "43
The quick brown fox jumps over the lazy dog" ||
    fail "the read program printed $(cat "$WORK/read_message.stdout")"

# ------------------------------------------------------------- the refusals
#
# Each fixture is a whole program that reads, then prints. The print must
# never happen: a runtime refusal ends the program, and one that went on
# would be measuring an empty Text as if it were the file.
runtime_refusal() {
    stem=$1
    code=$2
    build "$WORK/$stem" "$CASES/$stem.kofun"
    for run in first second
    do
        set +e
        (cd "$WORK/inputs" && "$WORK/$stem" >"$WORK/$stem.$run.stdout" \
            2>"$WORK/$stem.$run.stderr")
        status=$?
        set -e
        test "$status" -eq 1 ||
            fail "$stem exited $status instead of 1 on its $run run"
        cmp "$CASES/$stem.stderr" "$WORK/$stem.$run.stderr" >/dev/null ||
            fail "$stem did not report its golden diagnostic on its $run run"
        grep -qF "error[$code]:" "$WORK/$stem.$run.stderr" ||
            fail "$stem did not name $code"
        test ! -s "$WORK/$stem.$run.stdout" ||
            fail "$stem printed after its refusal on its $run run"
    done
}

runtime_refusal read_missing R042
runtime_refusal read_over_bound R043

# ----------------------------------------------------------------- the pair
#
# Every fixture, through both halves, on outcome, emitted C, and scope HIR.
node "$CASES/pair.mjs" "$COMPILER" "$WORK/pair" "$CASES"/*.kofun

printf '%s\n' \
    "PASS: a compiled program reads a file with read_text, the emitted C names the helper and compiles under -std=c11 -O2 -Wall -Wextra -Werror -pedantic, and the program prints the file's length and its text" \
    'PASS: a path that cannot be opened and a file over the 255-byte Text bound each end the program with exit 1, print nothing, and report exactly their registered runtime diagnostic (R042, R043), on a second run as well' \
    'PASS: the surface is lowered identically in both halves of the pair: same outcome, same emitted C, same scope HIR'
