#!/bin/sh
set -eu

# #1244, the E355 slice. A direct `return` of a `read` or `edit` authority
# parameter escapes a frame-bounded borrow as an owned value, and is refused
# E355 before carrier lowering. The controls keep the neighbouring behaviour:
# a borrow used inside an expression is not a direct return, and returning a
# whole `take` parameter is an allowed transfer that reaches the carrier
# refusal it always did.
#
# Every fixture is a whole program driven through the same `bin/kofun build`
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
