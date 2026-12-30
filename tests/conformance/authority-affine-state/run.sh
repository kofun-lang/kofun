#!/bin/sh
set -eu

# #1244. Observe the shared authority query in both production adapters
# before carrier lowering. Keep the original end-to-end CLI controls for
# read/edit escape, whole-binding transfers and ordinary shadowed values.
#
# Each checked-in program is driven through the same `bin/kofun build`
# a user runs. A refusal exits with its fixed status, prints exactly one line,
# matches its golden, and publishes no C artifact.

root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cases="$root/tests/conformance/authority-affine-state"
work=${TMPDIR:-/tmp}/kofun-authority-affine-state.$$
trap 'rm -rf "$work"' EXIT HUP INT TERM
mkdir -p "$work"
ASSERT_CONTEXT='authority affine state'
. "$root/tests/assertions/assert.sh"

KOFUN="$root/bin/kofun"

# #1836 and #1837. Compare both compilers on transfers, pipelines and
# ordinary moves of a local that shadows an authority parameter.
set -- "$cases"/pipeline_*.kofun "$cases"/take_reuse_*.kofun \
    "$root/tests/diagnostics/stage2/e353_authority_copy.kofun" \
    "$root/tests/diagnostics/stage2/e354_authority_reuse.kofun"
. "$root/bootstrap/stage2/build.sh"
kofun_stage2_build "$root" "$work/stage2"
node "$root/tests/conformance/callable-purity/pair.mjs" "$work/stage2" "$work/pair" "$@"

for level in 0 2; do
    "${CC:-cc}" -std=c11 -Wall -Wextra -Werror -pedantic "-O$level" \
        -I"$root/bootstrap/stage2" "$cases/flow-driver.c" -o "$work/driver-O$level"
done
node "$cases/check.mjs" "$work"
node "$root/tests/conformance/authority-structural-kind/list-payloads.mjs" "$work" adapters

for source in "$cases/read_return.kofun" "$cases/edit_return.kofun" \
    "$cases/expression_use.kofun" "$cases/take_return.kofun" "$@"; do
    stem=$(basename "$source" .kofun)
    expected_exit=1
    test "$stem" = take_return && expected_exit=3
    set +e
    "$KOFUN" build "$source" -o "$work/$stem.bin" \
        --emit-c "$work/$stem.c" >"$work/$stem.actual" 2>&1
    status=$?
    set -e
    test "$status" -eq "$expected_exit" ||
        fail "$stem exited $status instead of $expected_exit"
    test "$(wc -l <"$work/$stem.actual" | tr -d ' ')" -eq 1 ||
        fail "$stem printed more than one line"
    cmp "${source%.kofun}.stderr" "$work/$stem.actual" ||
        fail "$stem diagnostic differs from its golden"
    test ! -e "$work/$stem.c" ||
        fail "$stem committed a C artifact"
done

printf '%s\n' \
    'PASS: authority borrows, copies, transfers, pipeline subjects and call errors keep their distinct diagnostics'
