#!/usr/bin/env sh
set -eu

# RFC-0020 child 1 (#1754): `pure` on a callable parameter.
#
# The parenthesised and bare spellings parse in both halves of the Stage 2
# pair, the one-bit requirement reaches the scope HIR as `Fn[pure]` beside the
# unannotated `Fn`, the one subsumption rule (`pure (A) -> R` where `(A) -> R`
# is expected) accepts, and `pure` stays an ordinary identifier everywhere else
# (x30, x14, x15, x31). The argument rule (#1756) admits named functions with
# a pure summary, pure lambdas and forwarding of a pure parameter. Impure and
# unproven arguments have distinct refusals.
#
# The `member_` refusals are #1868: a member after a literal, a list literal,
# a parenthesised expression or a call result is refused as E2S32 naming the
# member. Each form used to be dropped without a word, so a `pure fn` could
# write `"victim.txt".read_text()` and read nothing.
# #1885 adds the postfixes the identifier branch does not lower, after an
# indexed element or a record field, and an index after those receivers.
# The `bound_` cases are #1890. A call through a binding that is not callable
# is refused under any builtin's name, and a callable binding named `len`,
# `print`, `to_text` or `text_slice` is also refused. Top-level declarations
# are ordinary function calls. `bound_builtin_names` checks the value uses.
#
# Positives build under strict C11 and ASan/UBSan, and both halves must agree
# on outcome, emitted C, tokens, and scope HIR. Refusals exit 1, write no C,
# and match their golden.

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
CASES="$ROOT/tests/conformance/callable-purity"
CC=${CC:-cc}
WORK=${KOFUN_CALLABLE_PURITY_WORK:-"$ROOT/build/callable-purity"}
. "$ROOT/bootstrap/stage2/build.sh"

fail() {
    printf '%s\n' "FAIL: $*" >&2
    exit 1
}

command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
command -v node >/dev/null 2>&1 || fail 'node is required for the pair check'
case $WORK in
    */callable-purity|*/callable-purity.*) ;;
    *) fail "work directory must end in callable-purity[.suffix]: $WORK" ;;
esac
rm -rf "$WORK"
mkdir -p "$WORK"

COMPILER="$WORK/kofun-stage2"
kofun_stage2_build "$ROOT" "$COMPILER"

for source in "$CASES"/*.kofun; do
    stem=$(basename "${source%.kofun}")
    golden="$CASES/$stem.stderr"
    test -f "$golden" || continue
    output="$WORK/$stem.c"
    set +e
    "$COMPILER" --compile-outcome "$source" "$output" \
        "$WORK/$stem.ir" "$WORK/$stem.tokens" >"$WORK/$stem.actual" 2>"$WORK/$stem.internal"
    status=$?
    set -e
    test "$status" -eq 1 || fail "$stem exited $status instead of 1"
    test ! -s "$WORK/$stem.internal" || fail "$stem wrote internal stderr"
    test ! -e "$output" || fail "$stem emitted C"
    cmp "$golden" "$WORK/$stem.actual" || fail "$stem diagnostic differs from its golden"
    printf '%s\n' "PASS: refusal $stem"
done

for source in "$CASES"/*.kofun; do
    stem=$(basename "${source%.kofun}")
    test -f "$CASES/$stem.stderr" && continue
    test -f "$CASES/$stem.ir" ||
        fail "$stem has neither a refusal golden nor an IR golden"
    test -f "$CASES/$stem.stdout" ||
        fail "$stem has no observation golden"
    "$COMPILER" --compile-outcome "$source" "$WORK/$stem.c" \
        "$WORK/$stem.ir" "$WORK/$stem.tokens" >"$WORK/$stem.actual"
    test -s "$WORK/$stem.c" || fail "the positive $stem emitted no C"
    cmp "$CASES/$stem.ir" "$WORK/$stem.ir" ||
        fail "$stem scope HIR differs from its golden"
    "$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
        -I"$ROOT/bootstrap/stage2" "$WORK/$stem.c" -o "$WORK/$stem"
    "$WORK/$stem" >"$WORK/$stem.stdout"
    cmp "$CASES/$stem.stdout" "$WORK/$stem.stdout" ||
        fail "the positive $stem observation changed"
    printf '%s\n' "PASS: positive $stem (strict C11)"
    "$CC" -std=c11 -O1 -g -fno-omit-frame-pointer \
        -fsanitize=address,undefined -fno-sanitize-recover=all \
        -I"$ROOT/bootstrap/stage2" "$WORK/$stem.c" -o "$WORK/$stem.sanitized"
    ASAN_OPTIONS=detect_leaks=1 "$WORK/$stem.sanitized" \
        >"$WORK/$stem.sanitized.stdout"
    cmp "$CASES/$stem.stdout" "$WORK/$stem.sanitized.stdout" ||
        fail "the sanitized positive $stem observation changed"
    printf '%s\n' "PASS: positive $stem (ASan/UBSan, no leaks)"
done

# #1947. A declaration must win over special builtin lowering, including
# statement print. Check both halves, generated C and API and CLI failures.
# Use the embedded O0 observer as the CLI seed too.
"$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$ROOT/tests/conformance/call-arguments/observer_test.c" -o "$WORK/observer"
node "$ROOT/tests/conformance/callable-purity/declarations/check.mjs" \
    "$WORK/declarations" "$WORK/observer" "$WORK/observer" "$COMPILER"

# #1869. Pin both sides of the print value rule and the earlier statement
# and effect diagnostics. impure_root_argument above owns the pure slot.
# #1870. The pure-boundary programs whose root spelling is resolved by scope
# HIR are compared here too, so both halves resolve it the same way.
node "$CASES/pair.mjs" "$COMPILER" "$WORK/pair" --arity "$CASES"/*.kofun \
    "$ROOT/tests/diagnostics/stage2/e2s35_print_value.kofun" \
    "$ROOT/tests/diagnostics/stage2/e2s13_print_call.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/callable_root.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/host_called_binding.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/host_called_local.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/host_called_shadow_real.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/host_called_local_outer.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/host_field_label.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/host_print_local_value.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/host_local_name.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/host_member_root.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/member_pipeline.kofun" \
    "$ROOT/tests/conformance/effects/pure-boundary/member_value.kofun"

printf '%s\n' 'PASS: pure callable type parsing, identity, subsumption, and pure-argument checking'
