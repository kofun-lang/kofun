#!/usr/bin/env sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
CASES="$ROOT/tests/conformance/adt/fixtures"
CC=${CC:-cc}
WORK=${KOFUN_ADT_WORK:-"$ROOT/build/adt"}
. "$ROOT/bootstrap/stage2/build.sh"

fail() {
    printf '%s\n' "FAIL: $*" >&2
    exit 1
}

command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
command -v node >/dev/null 2>&1 || fail 'node is required for the pair check'
case $WORK in
    */adt|*/adt.*) ;;
    *) fail "work directory must end in adt[.suffix]: $WORK" ;;
esac
rm -rf "$WORK"
mkdir -p "$WORK"

kofun_stage2_build "$ROOT" "$WORK/kofun-stage2"

# Declaration and constructor refusals: exit 1, the exact diagnostic, no C.
REFUSALS='ambiguous_constructor duplicate_constructor duplicate_type
missing_leading_variant_bar payload_type_mismatch unknown_constructor
wrong_constructor_arity'
for stem in $REFUSALS; do
    status=0
    "$WORK/kofun-stage2" --compile-outcome "$CASES/$stem.kofun" "$WORK/$stem.c" \
        "$WORK/$stem.ir" "$WORK/$stem.tokens" \
        >"$WORK/$stem.actual" 2>"$WORK/$stem.internal" || status=$?
    test "$status" -eq 1 || fail "$stem exited $status instead of 1"
    test ! -s "$WORK/$stem.internal" || fail "$stem wrote internal stderr"
    test ! -e "$WORK/$stem.c" || fail "$stem emitted C"
    cmp "$CASES/$stem.stderr" "$WORK/$stem.actual" ||
        fail "$stem diagnostic differs from its golden"
done
"$WORK/kofun-stage2" \
    "$CASES/enum_payload_functions.kofun" \
    "$WORK/enum_payload_functions.c" \
    "$WORK/enum_payload_functions.ir" \
    "$WORK/enum_payload_functions.tokens" >/dev/null
"$CC" -std=c11 -O2 -Wall -Wextra -Werror \
    "$WORK/enum_payload_functions.c" \
    -o "$WORK/enum_payload_functions"
"$WORK/enum_payload_functions" \
    >"$WORK/enum_payload_functions.stdout" \
    2>"$WORK/enum_payload_functions.stderr"
cmp "$CASES/enum_payload_functions.stdout" \
    "$WORK/enum_payload_functions.stdout" ||
    fail 'Stage 2 payload enum function output differs'
test ! -s "$WORK/enum_payload_functions.stderr" ||
    fail 'Stage 2 payload enum function wrote unexpected stderr'
grep '^static KofunEnumValue kofun_fn_make_reply' \
    "$WORK/enum_payload_functions.c" >/dev/null ||
    fail 'Stage 2 did not lower the enum-returning function'
grep '^static int64_t kofun_fn_consume(KofunEnumValue ' \
    "$WORK/enum_payload_functions.c" >/dev/null ||
    fail 'Stage 2 did not lower the enum parameter'

# #1503. A payload-free constructor in argument and return position, where it
# used to be reported as a binding with the wrong type. The fixture keeps the
# payload-carrying forms beside it so a change admitting one and breaking the
# other cannot pass.
"$WORK/kofun-stage2" \
    "$CASES/payload_free_constructor.kofun" \
    "$WORK/payload_free_constructor.c" \
    "$WORK/payload_free_constructor.ir" \
    "$WORK/payload_free_constructor.tokens" >/dev/null ||
    fail 'a payload-free constructor was refused as a value'
"$CC" -std=c11 -O2 -Wall -Wextra -Werror \
    "$WORK/payload_free_constructor.c" \
    -o "$WORK/payload_free_constructor"
"$WORK/payload_free_constructor" \
    >"$WORK/payload_free_constructor.stdout" \
    2>"$WORK/payload_free_constructor.stderr"
cmp "$CASES/payload_free_constructor.stdout" \
    "$WORK/payload_free_constructor.stdout" ||
    fail 'payload-free constructor output differs'
test ! -s "$WORK/payload_free_constructor.stderr" ||
    fail 'payload-free constructor wrote unexpected stderr'
# The bare form must lower to the same carrier the annotated route produces:
# tag 0, detail zero. A payload-free constructor that reached C as anything
# else would still print the right number through `classify`.
grep -F '((KofunEnumValue){INT64_C(0), INT64_C(0)})' \
    "$WORK/payload_free_constructor.c" >/dev/null ||
    fail 'the payload-free constructor did not lower to its declaration-order tag with a zero payload'

# #1576. An unannotated binding takes the declared enum result of its direct
# call. Before the fix, Stage 2 accepted the source but emitted an int64_t
# initialized from KofunEnumValue; compiling the generated C is the regression
# proof, and the grep keeps the exact carrier decision visible.
"$WORK/kofun-stage2" \
    "$CASES/inferred_enum_call.kofun" \
    "$WORK/inferred_enum_call.c" \
    "$WORK/inferred_enum_call.ir" \
    "$WORK/inferred_enum_call.tokens" >/dev/null ||
    fail 'an unannotated enum-returning call was refused'
"$CC" -std=c11 -O2 -Wall -Wextra -Werror \
    "$WORK/inferred_enum_call.c" \
    -o "$WORK/inferred_enum_call"
"$WORK/inferred_enum_call" >"$WORK/inferred_enum_call.stdout" \
    2>"$WORK/inferred_enum_call.stderr" ||
    fail 'the inferred enum-call fixture did not run'
cmp "$CASES/inferred_enum_call.stdout" \
    "$WORK/inferred_enum_call.stdout" ||
    fail 'the inferred enum-call fixture printed unexpected output'
test ! -s "$WORK/inferred_enum_call.stderr" ||
    fail 'the inferred enum-call fixture wrote unexpected stderr'
test "$(grep -c 'KofunEnumValue k_b[0-9]* = kofun_fn_decide();' \
    "$WORK/inferred_enum_call.c")" -eq 2 ||
    fail 'the inferred and annotated calls did not use the same enum carrier'

# #1873. A single-`Int` payload is checked on the executable path, in the
# three positions that lower it: an annotated initializer, a return and an
# argument. Each refusal exits 1 with its golden and writes no
# C. A malformed inner operation keeps its own code and byte, and the arity and
# foreign-constructor refusals still come first. Both halves of the pair must
# agree on every fixture, and the positive builds under strict C11.
PAYLOADS="$ROOT/tests/conformance/adt/stage2-payload"
for source in "$PAYLOADS"/*.kofun; do
    stem=$(basename "${source%.kofun}")
    golden="$PAYLOADS/$stem.stderr"
    test -f "$golden" || continue
    output="$WORK/payload-$stem.c"
    set +e
    "$WORK/kofun-stage2" --compile-outcome "$source" "$output" \
        "$WORK/payload-$stem.ir" "$WORK/payload-$stem.tokens" \
        >"$WORK/payload-$stem.actual" 2>"$WORK/payload-$stem.internal"
    status=$?
    set -e
    test "$status" -eq 1 || fail "payload $stem exited $status instead of 1"
    test ! -s "$WORK/payload-$stem.internal" ||
        fail "payload $stem wrote internal stderr"
    test ! -e "$output" || fail "payload $stem emitted C"
    cmp "$golden" "$WORK/payload-$stem.actual" ||
        fail "payload $stem diagnostic differs from its golden"
done
"$WORK/kofun-stage2" --compile-outcome "$PAYLOADS/payload_int_forms.kofun" \
    "$WORK/payload_int_forms.c" "$WORK/payload_int_forms.ir" \
    "$WORK/payload_int_forms.tokens" >/dev/null ||
    fail 'the Int payload forms were refused'
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
    "$WORK/payload_int_forms.c" -o "$WORK/payload_int_forms"
"$WORK/payload_int_forms" >"$WORK/payload_int_forms.stdout"
cmp "$PAYLOADS/payload_int_forms.stdout" "$WORK/payload_int_forms.stdout" ||
    fail 'the Int payload forms printed unexpected output'
node "$ROOT/tests/conformance/callable-purity/pair.mjs" "$WORK/kofun-stage2" \
    "$WORK/payload-pair" "$PAYLOADS"/*.kofun

node "$ROOT/tests/conformance/callable-purity/pair.mjs" "$WORK/kofun-stage2" \
    "$WORK/refusal-pair" $(for stem in $REFUSALS; do printf '%s ' "$CASES/$stem.kofun"; done)

printf '%s\n' \
    'PASS: duplicate, ambiguous, malformed, arity and payload constructor errors are exact, in both halves' \
    'PASS: Stage 2 executes payload enum arguments, returns, and catch-all bindings' \
    'PASS: a payload-free constructor is a value in argument and return position, lowering to its declaration-order tag with a zero payload' \
    'PASS: unannotated and annotated enum-returning calls lower to the same concrete-enum carrier' \
    'PASS: a single-Int payload is typed in initializer, return and argument position, in both halves'
