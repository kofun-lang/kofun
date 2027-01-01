#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/../../.." && pwd)
cases="$root/tests/conformance/call-arguments"
diagnostics="$root/tests/diagnostics/stage2"
. "$root/bootstrap/stage2/build.sh"
temporary=${TMPDIR:-/tmp}/kofun-call-arguments.$$
trap 'rm -rf "$temporary"' EXIT HUP INT TERM
mkdir -p "$temporary"

compiler=${CC:-cc}

"$compiler" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$cases/observer_test.c" -o "$temporary/observer"

fail() {
    printf 'FAIL: %s\n' "$1" >&2
    exit 1
}

observations=$(
    "$temporary/observer" "$cases/typed_and_owned.kofun"
)
expected_observations='call-argument|choose|1|0|174|180|text|label|Text|copy
call-argument|choose|0|1|188|196|number|amount|Int|copy
call-argument|consume|0|0|218|224|into|file|Int|take'
actual_observations=$(printf '%s\n' "$observations" |
    grep '^call-argument|')
test "$actual_observations" = "$expected_observations" ||
    fail 'labelled arguments did not retain source order and fixed HIR slots'

scope_hir=$(
    "$temporary/observer" "$cases/typed_and_owned.kofun" scope
)
printf '%s\n' "$scope_hir" |
    grep -F '|amount|immutable|Int|copy|initialized|' >/dev/null ||
    fail 'the first internal parameter name did not bind in HIR'
printf '%s\n' "$scope_hir" |
    grep -F '|label|immutable|Text|copy|initialized|' >/dev/null ||
    fail 'the second internal parameter name did not bind in HIR'
printf '%s\n' "$scope_hir" |
    grep -F '|file|immutable|Int|take|initialized|' >/dev/null ||
    fail 'the take mode did not reach the bound HIR slot'
if printf '%s\n' "$scope_hir" |
    grep -E '\|(number|text|into)\|immutable\|' >/dev/null; then
    fail 'an external label became a lexical body binding'
fi

mismatch=$(
    "$temporary/observer" \
        "$cases/reordered_optional_mismatch.kofun" diagnostic
)
test "$mismatch" = \
    'error[E2S147]: `input` is `Int?`; narrow it with a `null` comparison before using it as `Int` at byte 167' ||
    fail 'the existing optional type check did not use the bound label slot'

duplicate=$(
    "$temporary/observer" "$cases/label_only_duplicate.kofun" diagnostic
)
printf '%s\n' "$duplicate" |
    grep -F 'error[E2S16]: duplicate Core function `identity`' >/dev/null ||
    fail 'external labels participated in callable selection'

"$temporary/observer" \
    "$diagnostics/e2s162_unknown_call_label.kofun" E2S162 - ||
    fail 'E2S162 structured primary span changed'
"$temporary/observer" \
    "$diagnostics/e2s163_duplicate_call_label.kofun" E2S163 in ||
    fail 'E2S163 declaration-related span changed'
"$temporary/observer" \
    "$diagnostics/e2s164_missing_call_argument.kofun" E2S164 from ||
    fail 'E2S164 declaration-related span changed'
"$temporary/observer" \
    "$diagnostics/e2s165_positional_after_label.kofun" E2S165 - ||
    fail 'E2S165 structured primary span changed'
"$temporary/observer" \
    "$diagnostics/e2s166_internal_name_as_label.kofun" E2S166 text ||
    fail 'E2S166 declaration-related span changed'

# #1537. A declaration with more parameters than the fixed-slot lowering can
# carry is refused by a sentence that names the bound, not by one that names a
# label the declaration plainly has.
#
# The binder used to hold its parameter table in five arrays of eight and stop
# filling them at the eighth, so a ninth parameter was never recorded and the
# label naming it matched nothing:
#
#     error[E2S162]: unknown call label `i`
#
# Nine parameters were never the problem -- the same declaration called
# positionally compiled and ran, and `positional_beyond_bound` below still
# does. The bound belongs to the labelled lowering alone.
bounded=$(
    "$temporary/observer" "$cases/labelled_parameter_bound.kofun" diagnostic
)
printf '%s\n' "$bounded" |
    grep -F 'error[E2S158]: a labelled call binds at most 8 parameters; `nine` declares 9' \
    >/dev/null ||
    fail "a labelled call past the bound did not name the bound: $bounded"
printf '%s\n' "$bounded" | grep -F 'E2S162' >/dev/null &&
    fail 'a labelled call past the bound still reports an unknown label'

# The same nine parameters, called positionally, are accepted. This is what
# makes the sentence above a statement about the labelled lowering rather than
# about the declaration, and it is the half a fix could most easily break.
positional=$(
    "$temporary/observer" "$cases/positional_beyond_bound.kofun" diagnostic
)
test -z "$positional" ||
    fail "nine positional parameters were refused: $positional"

# Compile the canonical Stage 2 seed itself, then make source order disagree
# with declaration order. C11's comma operator must assign the fixed
# temporaries as written before the ABI-ordered call runs.
kofun_stage2_build "$root" "$temporary/stage2"

# The observer embeds the unoptimized compiler. Use it for both the
# structured span and CLI checks alongside the shared optimized seed.
node "$root/tests/conformance/call-arguments/int-slots/check.mjs" \
    "$temporary/int-slots" "$temporary/observer" "$temporary/observer" "$temporary/stage2"

# Lower one case and run it against its golden. `stem` names the fixture and
# the artifacts, so a second case cannot silently assert against the first
# one's output.
#
# Each step is tested rather than left to `set -e`. A refused compile writes
# its sentence to the capture file and returns non-zero, so the bare form took
# the whole gate down with an exit status and no output at all — the one
# failure mode where the reader most needs the sentence is the one that used
# to swallow it.
executes_case() {
    stem=$1
    label=$2
    if ! "$temporary/stage2" "$cases/$stem.kofun" \
        "$temporary/$stem.c" "$temporary/$stem.ir" \
        "$temporary/$stem.tokens" >"$temporary/$stem.compiler"; then
        fail "$label was refused: $(sed -n 1p "$temporary/$stem.compiler")"
    fi
    "$compiler" -std=c11 -O2 -Wall -Wextra -Werror -I "$root/unicode" \
        "$temporary/$stem.c" -o "$temporary/$stem.program" ||
        fail "$label emitted C that does not compile"
    "$temporary/$stem.program" >"$temporary/$stem.stdout" ||
        fail "$label exited non-zero"
    cmp "$cases/$stem.stdout" "$temporary/$stem.stdout" ||
        fail "$label did not evaluate once in source order"
}

# The emitted artifact must carry no trace of the surface labels and no
# runtime machinery to resolve them.
no_runtime_dispatch() {
    emitted=$1
    labels=$2
    label=$3
    if grep -E "$labels"'|label_(map|dictionary)|malloc|calloc|realloc' \
        "$emitted" >/dev/null; then
        fail "$label retained labels, runtime dispatch, or allocation"
    fi
}

# The call-start byte keys every temporary at one call site. Reading it from
# slot 0 and interpolating it into the other patterns is what makes these
# assertions describe a single call rather than three unrelated sites.
call_site_key() {
    sed -n 's/.*kofun_call_arg_\([0-9][0-9]*\)_0 .*/\1/p' "$1" | sed -n 1p
}

# #1097: the all-Int slice.
executes_case source_order_int 'labelled Int call'
temporary_count=$(grep -c 'int64_t kofun_call_arg_[0-9][0-9]*_[01] = INT64_C(0);' \
    "$temporary/source_order_int.c")
test "$temporary_count" -eq 2 ||
    fail 'labelled Int call did not reserve exactly two fixed temporaries'
int_key=$(call_site_key "$temporary/source_order_int.c")
test -n "$int_key" ||
    fail 'labelled Int call reserved no keyed temporary'
grep -F "(kofun_call_arg_${int_key}_1 = " "$temporary/source_order_int.c" \
    >/dev/null ||
    fail 'labelled Int call did not key both temporaries to one call site'
grep -E "kofun_call_arg_${int_key}_1 = .*kofun_call_arg_${int_key}_0 = .*kofun_fn_combine\(kofun_call_arg_${int_key}_0, kofun_call_arg_${int_key}_1\)" \
    "$temporary/source_order_int.c" >/dev/null ||
    fail 'generated C did not sequence source order before ABI order'
no_runtime_dispatch "$temporary/source_order_int.c" 'as_first|as_second' \
    'generated C'

# #1107 widened the same fixed-slot lowering to the Text and List[Int]
# carriers the positional path already executes. Mixing all three in one call,
# written in an order that is not the declaration order, is what distinguishes
# source-order evaluation from ABI order: `1` and `3` print before the callee
# body's `42`, and each marker prints exactly once.
#
# The per-slot declaration assertions below pin the carrier each slot is
# reserved with. A carrier regression would also fail the `-Werror` build two
# lines up, but as an opaque diagnostic inside generated C; these name the
# defect instead.
executes_case source_order_carriers 'mixed-carrier labelled call'
carriers_key=$(call_site_key "$temporary/source_order_carriers.c")
test -n "$carriers_key" ||
    fail 'mixed-carrier call reserved no keyed temporary'
grep -F "const char *kofun_call_arg_${carriers_key}_0 = \"\";" \
    "$temporary/source_order_carriers.c" >/dev/null ||
    fail 'the Text slot did not reserve a const char * temporary'
grep -F "KofunIntListValue kofun_call_arg_${carriers_key}_1 = KOFUN_LIST_INT_ZERO;" \
    "$temporary/source_order_carriers.c" >/dev/null ||
    fail 'the List[Int] slot did not reserve a KofunIntListValue temporary'
grep -F "int64_t kofun_call_arg_${carriers_key}_2 = INT64_C(0);" \
    "$temporary/source_order_carriers.c" >/dev/null ||
    fail 'the Int slot did not reserve an int64_t temporary'
# Newlines are squeezed out first: the sequencing property is about operator
# order, not about the emitter keeping the expression on one physical line.
tr -d '\n' <"$temporary/source_order_carriers.c" |
    grep -E "kofun_call_arg_${carriers_key}_2 = .*kofun_call_arg_${carriers_key}_0 = .*kofun_call_arg_${carriers_key}_1 = .*kofun_fn_describe\(kofun_call_arg_${carriers_key}_0, kofun_call_arg_${carriers_key}_1, kofun_call_arg_${carriers_key}_2\)" \
    >/dev/null ||
    fail 'mixed-carrier C did not sequence source order before ABI order'
no_runtime_dispatch "$temporary/source_order_carriers.c" \
    'as_label|as_values|as_count' 'mixed-carrier C'

# #1189 completes the bounded carrier matrix. Optional[Int], concrete enum,
# and nominal record values each reserve their actual C carrier; the written
# order 3, 2, 0, 1 is sequenced once before the declaration-order ABI vector.
executes_case reordered_optional 'reordered Optional[Int] labelled call'
executes_case source_order_wide 'Optional/enum/record labelled call'
wide_key=$(call_site_key "$temporary/source_order_wide.c")
test -n "$wide_key" ||
    fail 'wide-carrier call reserved no keyed temporary'
grep -F "KofunOptionalInt kofun_call_arg_${wide_key}_0 = KOFUN_OPTIONAL_INT_NONE;" \
    "$temporary/source_order_wide.c" >/dev/null ||
    fail 'the Optional[Int] slot did not reserve its aggregate carrier'
grep -F "KofunEnumValue kofun_call_arg_${wide_key}_1 = KOFUN_ENUM_ZERO;" \
    "$temporary/source_order_wide.c" >/dev/null ||
    fail 'the enum slot did not reserve KofunEnumValue'
grep -F "KofunRecord_Ticket kofun_call_arg_${wide_key}_2 = ((KofunRecord_Ticket){0});" \
    "$temporary/source_order_wide.c" >/dev/null ||
    fail 'the nominal record slot did not reserve its record carrier'
grep -F "int64_t kofun_call_arg_${wide_key}_3 = INT64_C(0);" \
    "$temporary/source_order_wide.c" >/dev/null ||
    fail 'the Int companion slot changed carrier'
tr -d '\n' <"$temporary/source_order_wide.c" |
    grep -E "kofun_call_arg_${wide_key}_3 = .*kofun_call_arg_${wide_key}_2 = .*kofun_call_arg_${wide_key}_0 = .*kofun_call_arg_${wide_key}_1 = .*kofun_fn_inspect\(kofun_call_arg_${wide_key}_0, kofun_call_arg_${wide_key}_1, kofun_call_arg_${wide_key}_2, kofun_call_arg_${wide_key}_3\)" \
    >/dev/null ||
    fail 'wide-carrier C did not sequence source order before ABI order'
no_runtime_dispatch "$temporary/source_order_wide.c" \
    'as_number|as_ticket|as_optional|as_reply' 'wide-carrier C'

# A bare binding placed in a `take` parameter slot is one semantic move even
# though C implements the fixed slot as an ordinary assignment. Reusing it in
# a second call must reach the existing registered E2S123 producer.
executes_case owned_carrier 'ownership-bearing labelled call'
owned_key=$(call_site_key "$temporary/owned_carrier.c")
test -n "$owned_key" ||
    fail 'ownership-bearing call reserved no keyed temporary'
test "$(grep -c "kofun_call_arg_${owned_key}_0 = k_b" \
    "$temporary/owned_carrier.c")" -eq 1 ||
    fail 'ownership-bearing value did not move into its slot exactly once'

# #1191 admits the accepted trailing-lambda form: `callee(...) fn(p) => e`.
# The lambda binds the final functional parameter without being written
# between the parentheses, so this case proves the two orders stay separate
# while an argument sits outside them — the labelled `2`, `1` still evaluate
# in source order, the ABI vector is still declaration order (`12`), and the
# trailing lambda runs last over the result (`112`).
executes_case trailing_lambda 'trailing lambda after labelled arguments'
trailing_key=$(call_site_key "$temporary/trailing_lambda.c")
test -n "$trailing_key" ||
    fail 'trailing-lambda call reserved no keyed temporary'
# Two carriers, not three. The trailing lambda is a lifted function's address:
# there is nothing to sequence ahead of the call, and an `int64_t` carrier
# would both mistype the slot and be passed unassigned.
trailing_count=$(grep -c "int64_t kofun_call_arg_${trailing_key}_[0-9][0-9]* = INT64_C(0);" \
    "$temporary/trailing_lambda.c")
test "$trailing_count" -eq 2 ||
    fail 'the trailing lambda slot reserved a carrier instead of an address'
# The lifted name is keyed by the `(` of the lambda's parameter list, so the
# walk that emits the definition and the walk that emits the reference agree.
trailing_lifted=$(sed -n \
    's/.*\(kofun_lambda_at[0-9][0-9]*\)(int64_t .*/\1/p' \
    "$temporary/trailing_lambda.c" | sed -n 1p)
test -n "$trailing_lifted" ||
    fail 'the trailing lambda was not lifted to a top-level function'
tr -d '\n' <"$temporary/trailing_lambda.c" |
    grep -E "kofun_call_arg_${trailing_key}_1 = .*kofun_call_arg_${trailing_key}_0 = .*kofun_fn_combine\(kofun_call_arg_${trailing_key}_0, kofun_call_arg_${trailing_key}_1, ${trailing_lifted}\)" \
    >/dev/null ||
    fail 'trailing-lambda C did not place the lifted address in the final slot'
no_runtime_dispatch "$temporary/trailing_lambda.c" 'as_first|as_second|then' \
    'trailing-lambda C'

# Wider carriers and lexical callable bindings remain explicit unsupported
# lowering. They may retain parsed IR/tokens, but must not commit C. The
# shadow case is particularly important: spelling alone must never redirect a
# callable parameter to a same-named top-level function.
unsupported_case() {
    source=$1
    expected=$2
    label=$3
    rm -f "$temporary/unsupported.c" "$temporary/unsupported.ir" \
        "$temporary/unsupported.tokens" "$temporary/unsupported.stdout" \
        "$temporary/unsupported.stderr"
    set +e
    "$temporary/stage2" "$source" \
        "$temporary/unsupported.c" "$temporary/unsupported.ir" \
        "$temporary/unsupported.tokens" \
        >"$temporary/unsupported.stdout" 2>"$temporary/unsupported.stderr"
    unsupported_status=$?
    set -e
    test "$unsupported_status" -eq 1 ||
        fail "$label did not retain its exact refusal status"
    test ! -s "$temporary/unsupported.stderr" ||
        fail "$label wrote stderr"
    test "$(cat "$temporary/unsupported.stdout")" = "$expected" ||
        fail "$label diagnostic changed"
    test ! -e "$temporary/unsupported.c" ||
        fail "$label committed C"
}

unsupported_case "$cases/double_move_carrier.kofun" \
    "$(cat "$cases/double_move_carrier.diagnostic")" \
    'double move through a take-labelled slot'
# Two refusals shared one sentence until #1399, and only one of them was a
# hold. This one is a v1 rule: a labelled argument names a parameter of the
# declaration being called, and a callee that resolves to a lexical binding
# has no declaration to name against. It reads as its own rule now, so
# nothing promises it will start working when #882 finishes.
unsupported_case "$cases/shadowed_callable.kofun" \
    'error[E2S158]: labelled arguments name the parameters of a top-level declaration; this callee is a lexical binding and has none at byte 212' \
    'shadowed callable parameter'
# The other one was the hold, and #1399 is where it ends. `lifted_lambda_call`
# is asserted below as a case that runs.
unsupported_case "$cases/assigned_lambda.kofun" \
    'error[E2S10]: unsupported Core statement at byte 505' \
    'lambda assigned to an existing binding'
# The case above is about where a labelled call may appear. This one was about
# what a trailing lambda's body may be, and #1398 moved it: the block body
# executes, and the assertion above is left untouched, which is exactly what
# the held comment asked of whoever landed this.
#
#   trailing_lambda_block             the same lifted function the expression
#                                     body produces, observed by the same value
#   trailing_lambda_block_statements  what a block body is for: a local, a
#                                     nested block, and an early return
executes_case trailing_lambda_block 'trailing lambda with a block body'
executes_case trailing_lambda_block_statements \
    'block body with a local, a nested block, and an early return'

# The boundary moved from "block body" to "what the body may contain", so the
# position is now the boundary and it is named rather than misparsed. Before
# #1398 a block-bodied lambda outside the trailing position reported
# `E2S35 unknown lexical binding` about the lambda's own parameter — a symbol
# the author did not write.
unsupported_case "$cases/block_lambda_let_position.kofun" \
    'error[E2S158]: a block-bodied lambda is recognized only in the trailing position at byte 440' \
    'block-bodied lambda in a let initializer'
unsupported_case "$cases/block_lambda_argument_position.kofun" \
    'error[E2S158]: a block-bodied lambda is recognized only in the trailing position at byte 334' \
    'block-bodied lambda in ordinary argument position'

# #1399, the last of #882. A labelled call inside a lifted lambda is lowered,
# and the property that makes it lowerable is *where* its fixed-slot carriers
# are declared: in the lifted function that reads them, not in the source
# function the lambda was written in.
#
# Splitting the emitted C at the lifted definitions is the only way to tell
# "declared in the lambda" from "declared somewhere in this file". A single
# grep over the whole translation unit passes on the bug these cases are about.
split_lifted() {
    awk -v inside="$2" -v outside="$3" '
        /^static int64_t kofun_lambda_[0-9A-Za-z_]*\(.*\) \{$/ { lifted = 1 }
        { print > (lifted ? inside : outside) }
        lifted && /^\}$/ { lifted = 0 }
    ' "$1"
}

# Lower one case without compiling it. The placement assertions below have to
# read emitted C that has not been through `cc` yet, and the order is the
# point: a carrier declared in the wrong function is either unused there or
# undeclared where it is read, so `-Werror` refuses it too. If the compile ran
# first it would refuse it first, every time, and these assertions could never
# fail — they would pass forever while proving nothing. Emitting first is what
# keeps them the guard, and what turns an opaque diagnostic inside generated C
# into a sentence naming the defect.
emits_case() {
    stem=$1
    label=$2
    if ! "$temporary/stage2" "$cases/$stem.kofun" \
        "$temporary/$stem.c" "$temporary/$stem.ir" \
        "$temporary/$stem.tokens" >"$temporary/$stem.compiler"; then
        fail "$label was refused: $(sed -n 1p "$temporary/$stem.compiler")"
    fi
}

# One labelled call in `main` and one in a lambda lifted out of it. The walk
# that declares carriers runs over the source text of both, so each call has
# to be keyed to the body that emits it, and each key must appear on exactly
# one side of the split.
and_body_label='a labelled call in a function and one in a lambda lifted out of it'
emits_case lifted_lambda_and_body "$and_body_label"
split_lifted "$temporary/lifted_lambda_and_body.c" \
    "$temporary/and_body.inside" "$temporary/and_body.outside"
# Containment is asserted before the two keys are compared, and the order is
# not cosmetic. `call_site_key` reads the first key in a file, so a run that
# declares the lifted pair in the enclosing function as well can hand back the
# same key from both sides — which reports as "one call site" and describes
# neither the defect nor where to look.
inside_key=$(call_site_key "$temporary/and_body.inside")
test -n "$inside_key" ||
    fail 'the lifted lambda body reserved no keyed temporary'
test "$(grep -c "kofun_call_arg_${inside_key}_" \
    "$temporary/and_body.outside")" -eq 0 ||
    fail 'the lifted call carriers were declared outside the lifted body too'
outside_key=$(call_site_key "$temporary/and_body.outside")
test -n "$outside_key" ||
    fail 'the enclosing function reserved no keyed temporary'
test "$outside_key" != "$inside_key" ||
    fail 'both labelled calls were keyed to one call site'
test "$(grep -c "kofun_call_arg_${outside_key}_" \
    "$temporary/and_body.inside")" -eq 0 ||
    fail 'a carrier of the enclosing call appeared inside the lifted body'

# The nested case has exactly one labelled call and it belongs to the
# innermost lambda, so nothing outside a lifted body may name its carriers.
emits_case lifted_lambda_nested \
    'labelled call in a lambda nested in another lambda'
split_lifted "$temporary/lifted_lambda_nested.c" \
    "$temporary/nested.inside" "$temporary/nested.outside"
nested_key=$(call_site_key "$temporary/nested.inside")
test -n "$nested_key" ||
    fail 'the innermost lambda reserved no keyed temporary'
test "$(grep -c 'kofun_call_arg_' "$temporary/nested.outside")" -eq 0 ||
    fail 'a nested lambda carrier was declared outside every lifted body'

# Placement holds. Now the same programs have to compile, run, and print their
# answers — the four bodies a call can occupy, plus the two-body case.
executes_case lifted_lambda_call 'labelled call in a let-bound lambda'
executes_case lifted_lambda_argument 'labelled call in an argument lambda'
executes_case lifted_lambda_block \
    'two labelled calls in a block-bodied trailing lambda'
executes_case lifted_lambda_nested \
    'labelled call in a lambda nested in another lambda'
executes_case lifted_lambda_and_body "$and_body_label"
for lifted_stem in lifted_lambda_call lifted_lambda_argument \
    lifted_lambda_block lifted_lambda_nested lifted_lambda_and_body; do
    no_runtime_dispatch "$temporary/$lifted_stem.c" 'as_first|as_second' \
        "$lifted_stem C"
done

# #1190 recognizes `subject |> callee(arguments)` as one production and fails
# closed before slot binding. What it buys is the diagnostic: before it, every
# one of these reported an argument list the author did not get wrong —
# `E2S164 missing argument \`base\`` or `E2S17 expects 2, got 1` — and never
# mentioned the pipeline that was actually unsupported. Each shape outside the
# production gets its own wording, so a later slice admitting one leaves the
# others' evidence standing.
# #1228 admits them. These three were refusal fixtures through #1190, #1226 and
# #1227; converting rather than deleting them keeps the record that the
# boundary moved, and each now protects the *behaviour* its refusal used to
# describe.
#
# What each is here for, so a future disagreement is easy to adjudicate:
#   pipeline_subject           - the labelled rest binds by declaration slot
#   pipeline_positional_rest   - a positional rest starts at slot 1, not 0
#   pipeline_coalescing_subject- `??` binds inside the subject, at runtime
executes_case pipeline_subject 'labelled-rest pipeline'
executes_case pipeline_positional_rest 'positional-rest pipeline'
executes_case pipeline_coalescing_subject 'pipeline over a coalescing subject'

# The ordering the whole slice exists for. `1` is the subject and prints first,
# `2` is the explicit argument, and `12` is the callee reading slots in
# declaration order — so the subject evaluated first, each value exactly once,
# and the ABI vector ran only after both assignments.
executes_case pipeline_source_order 'pipeline evaluates the subject first'
pipeline_key=$(call_site_key "$temporary/pipeline_source_order.c")
test -n "$pipeline_key" ||
    fail 'pipeline reserved no keyed temporary'
# The subject's assignment precedes the explicit argument's, and the call
# follows both. A pipeline-only emitter or a second temporary family would
# break this pattern rather than merely reorder it.
tr -d '\n' <"$temporary/pipeline_source_order.c" |
    grep -E "kofun_call_arg_${pipeline_key}_0 = .*kofun_call_arg_${pipeline_key}_1 = .*kofun_fn_combine\(kofun_call_arg_${pipeline_key}_0, kofun_call_arg_${pipeline_key}_1\)" \
    >/dev/null ||
    fail 'pipeline C did not assign the subject before the argument and the call'
# `|>` must not survive into the artifact, and neither may the labels or any
# runtime dispatch. This is where a second namespace would show first.
no_runtime_dispatch "$temporary/pipeline_source_order.c" \
    'as_first|as_second' 'pipeline C'
if grep -F '|>' "$temporary/pipeline_source_order.c" >/dev/null; then
    fail 'pipeline C retained the pipe operator'
fi
unsupported_case "$cases/pipeline_bare_target.kofun" \
    'error[E2S158]: a pipeline target must be a direct call written with its parentheses at byte 105' \
    'pipeline with a bare callee'
# A member target has its parentheses, so the bare-callee wording would name the
# wrong defect. These two are separate assertions because they are separate
# boundaries, and the corpus row that motivated it — tests/usability row 8 —
# is a member pipeline, not a bare one.
unsupported_case "$cases/pipeline_member_target.kofun" \
    'error[E2S158]: a pipeline target must be a top-level function, not a member call at byte 84' \
    'pipeline with a member target'
# #1396 admits the chain. It was a refusal fixture through #1190, #1226,
# #1227 and #1228; converting rather than deleting it keeps the record that
# the boundary moved, and it now protects the behaviour its refusal described.
#
#   pipeline_chain      - two stages, labelled rest: the markers make the
#                         per-stage order observable. `1` is the first stage's
#                         subject and `2` its argument; `3` is the second
#                         stage's argument, and the second stage's subject is
#                         the first stage's result, so it has no marker of its
#                         own. A chain that re-evaluated an earlier stage would
#                         print a marker twice.
#   pipeline_chain_deep - three stages and a positional rest, so the subject
#                         takes slot 0 at every depth and each argument starts
#                         at slot 1.
executes_case pipeline_chain 'left-associated pipeline chain'
executes_case pipeline_chain_deep 'three-stage pipeline chain'

# Every stage keys its temporaries off its own call-start byte, which is what
# lets the chain reuse the one family instead of naming a second one. Counting
# the keys is how a chain-only namespace would show up here.
chain_key_count=$(sed -n \
    's/.*int64_t kofun_call_arg_\([0-9][0-9]*\)_0 = INT64_C(0);.*/\1/p' \
    "$temporary/pipeline_chain.c" | sort -u | wc -l | tr -d ' ')
test "$chain_key_count" -eq 2 ||
    fail 'two-stage chain did not reserve exactly two keyed call sites'
deep_key_count=$(sed -n \
    's/.*int64_t kofun_call_arg_\([0-9][0-9]*\)_0 = INT64_C(0);.*/\1/p' \
    "$temporary/pipeline_chain_deep.c" | sort -u | wc -l | tr -d ' ')
test "$deep_key_count" -eq 3 ||
    fail 'three-stage chain did not reserve exactly three keyed call sites'

# The structural claim the goldens cannot make: stage one's whole call sits
# *inside* stage two's slot-0 assignment, and stage two's own argument is
# assigned after it. That is what makes the chain evaluate left to right
# without a chain-only emitter — an implementation that flattened the stages
# would still print the same numbers.
chain_inner=$(sed -n \
    's/.*int64_t kofun_call_arg_\([0-9][0-9]*\)_0 = INT64_C(0);.*/\1/p' \
    "$temporary/pipeline_chain.c" | sed -n 1p)
chain_outer=$(sed -n \
    's/.*int64_t kofun_call_arg_\([0-9][0-9]*\)_0 = INT64_C(0);.*/\1/p' \
    "$temporary/pipeline_chain.c" | sed -n 2p)
test -n "$chain_inner" && test -n "$chain_outer" ||
    fail 'chain reserved no keyed temporaries'
tr -d '\n' <"$temporary/pipeline_chain.c" |
    grep -E "kofun_call_arg_${chain_outer}_0 = \(\(kofun_call_arg_${chain_inner}_0 = .*kofun_fn_combine\(kofun_call_arg_${chain_inner}_0, kofun_call_arg_${chain_inner}_1\)\).*kofun_call_arg_${chain_outer}_1 = .*kofun_fn_combine\(kofun_call_arg_${chain_outer}_0, kofun_call_arg_${chain_outer}_1\)" \
    >/dev/null ||
    fail 'chain C did not nest the earlier stage inside the later subject'
no_runtime_dispatch "$temporary/pipeline_chain.c" \
    'as_first|as_second' 'pipeline chain C'
no_runtime_dispatch "$temporary/pipeline_chain_deep.c" \
    'as_first|as_second' 'deep pipeline chain C'
for chain_emitted in pipeline_chain pipeline_chain_deep; do
    if grep -F '|>' "$temporary/$chain_emitted.c" >/dev/null; then
        fail "$chain_emitted C retained the pipe operator"
    fi
done
# #1397 admits the composition: the lambda attaches to the call, then the
# pipeline rewrite applies. The three fixtures cover what could each be wrong
# on its own:
#
#   pipeline_trailing_lambda       - the specified order, made observable
#   pipeline_take_trailing_lambda  - a `take` subject and a lambda in one call
#   pipeline_chain_trailing_lambda - a chain stage carrying a lambda, which
#                                    #1396 and #1397 each held for the other
executes_case pipeline_trailing_lambda 'pipeline with a trailing lambda'
executes_case pipeline_take_trailing_lambda 'take subject with a trailing lambda'
executes_case pipeline_chain_trailing_lambda 'chain stage with a trailing lambda'

# The structural claim the goldens cannot make. The subject and the explicit
# argument are assigned into the one keyed family, in that order, and the
# lambda reaches the ABI vector as a lifted address rather than through a
# carrier of its own — a lambda that took a slot would leave that carrier
# unassigned at the call.
trailing_pipeline_key=$(call_site_key "$temporary/pipeline_trailing_lambda.c")
test -n "$trailing_pipeline_key" ||
    fail 'pipeline with a trailing lambda reserved no keyed temporary'
tr -d '\n' <"$temporary/pipeline_trailing_lambda.c" |
    grep -E "kofun_call_arg_${trailing_pipeline_key}_0 = .*kofun_call_arg_${trailing_pipeline_key}_1 = .*kofun_fn_fold\(kofun_call_arg_${trailing_pipeline_key}_0, kofun_call_arg_${trailing_pipeline_key}_1, kofun_lambda_at[0-9]+\)" \
    >/dev/null ||
    fail 'pipeline C did not assign subject then argument and pass the lambda by address'
if grep -E "kofun_call_arg_${trailing_pipeline_key}_2" \
    "$temporary/pipeline_trailing_lambda.c" >/dev/null
then
    fail 'the trailing lambda reserved a carrier it never assigns'
fi
no_runtime_dispatch "$temporary/pipeline_trailing_lambda.c" \
    'into|action' 'pipeline trailing lambda C'
for trailing_emitted in pipeline_trailing_lambda pipeline_take_trailing_lambda \
    pipeline_chain_trailing_lambda
do
    if grep -F '|>' "$temporary/$trailing_emitted.c" >/dev/null; then
        fail "$trailing_emitted C retained the pipe operator"
    fi
done

# #1226 binds the subject to slot 0 before any explicit argument is read. Both
# halves of that are asserted, because either alone would pass while the call
# was still wrong: the subject must take slot 0 at source index 0, and the
# explicit arguments must then start at slot 1 rather than overwrite it.
#
# The externally labelled case is the one that proves the rule rather than a
# coincidence: `into` is slot 0's declared label, and the subject binds it
# without the label being written anywhere in the call.
subject_binding=$(
    "$temporary/observer" "$cases/pipeline_subject.kofun" |
        grep '^call-argument|'
)
test "$subject_binding" = 'call-argument|add|0|0|121|121|unlabelled|base|Int|copy
call-argument|add|1|1|134|141|delta|amount|Int|copy' ||
    fail 'pipeline subject did not bind slot 0 ahead of the labelled argument'

# The positional case is where a missing slot-0 binding would be invisible:
# without it the written `2` binds slot 0 and the call looks well formed.
positional_binding=$(
    "$temporary/observer" "$cases/pipeline_positional_rest.kofun" |
        grep '^call-argument|'
)
test "$positional_binding" = 'call-argument|add|0|0|115|115|unlabelled|base|Int|copy
call-argument|add|1|1|128|128|unlabelled|amount|Int|copy' ||
    fail 'positional explicit arguments did not start at slot 1'

# Supplying slot 0 again by its declared label is an ordinary duplicate, and
# reaches the existing E2S163 producer with the declaration as its related span
# — the subject binding is a binding like any other, not a special case beside
# the binder.
unsupported_case "$cases/pipeline_duplicate_slot_zero.kofun" \
    'error[E2S163]: duplicate call label `into` at byte 139' \
    'pipeline subject and an explicit argument for slot 0'

# #1227 checks the bound call. Effective arity is one subject plus the written
# arguments, so this reports 3 for a two-parameter callee — the count is now
# right, rather than merely kept away by an earlier refusal. Asserting the
# overflow is what distinguishes those two: the four canonical shapes stopped
# reaching E2S17 the moment #1190 refused them, whether or not anything counted.
unsupported_case "$cases/pipeline_effective_arity.kofun" \
    'error[E2S17]: Core function `add` expects 2 arguments, got 3 at byte 124' \
    'pipeline effective arity counts the subject'

# The subject is checked against slot 0 and reported at its own span. Pointing
# at the callee would name the one token that is not wrong.
unsupported_case "$cases/pipeline_subject_type_mismatch.kofun" \
    'error[E2S15]: Core function `add` expects Int for argument 1, got Text at byte 126' \
    'pipeline subject type is checked against slot 0'

# #1487. A binding whose initializer is a pipeline carries the declared result
# of that pipeline's last stage. Both directions are here because the refusal
# alone would be bought by refusing everything, and the executing case alone
# would be satisfied by carrying no type — which is exactly what it did.
#
# `pipeline_binding` also proves the type comes from the *last* stage rather
# than the first: `quadrupled` is a two-stage chain, and `describe` accepts
# what `twice` returns, not what `start` was.
unsupported_case "$cases/pipeline_binding_type_mismatch.kofun" \
    'error[E2S15]: Core function `shout` expects Text for argument 1, got Int at byte 478' \
    'a binding typed from its pipeline is checked against slot 0'
executes_case pipeline_binding 'binding typed from its pipeline'

# RFC-0010, reached without a label: the subject flows into a `take` slot 0, so
# it moves exactly once and the later use is the existing E2S123 with both
# spans. `move_call_binding` admits it on the declared mode of slot 0 rather
# than on how it was written, because a subject is never written with a label.
unsupported_case "$cases/pipeline_take_subject.kofun" \
    'error[E2S123]: `ticket` was moved by `take` and cannot be used again at bytes 280..286; moved by `take` at bytes 241..247' \
    'pipeline subject moves once into a take slot'

# This fixture protects the *code*, not the model: it asserts that something
# does **not** happen. A compound subject transfers nothing, because there is
# no binding for a move to invalidate — so `left` is still readable afterwards,
# and its `1` in the golden is the whole proof. A synthetic move would make
# that read E2S123 and this case would stop running at all.
#
# It has already earned its place once. The bare-binding test measured the
# subject with `expression_end`, which since #1190 swallows the whole
# `subject |> callee(...)`; every subject looked compound and no move was ever
# recorded. Only a case that must keep running distinguished that from a
# correct rule — the bare case passed either way. The extent must be measured
# with `coalescing_expression_end`.
executes_case pipeline_compound_subject 'compound pipeline subject records no move'

# The spans the binder in #1226 inherits. Asserting them here is what makes the
# production reviewable before anything consumes it: a recognizer that refuses
# everything looks identical to one that recognizes nothing, unless it publishes
# what it saw.
#
# `subject end` is the subject's own end, not the pipe's offset — they differ by
# the trivia between them, and a field repeating another one would be worth
# nothing to its reader.
pipeline_spans=$(
    "$temporary/observer" "$cases/pipeline_subject.kofun" |
        grep '^pipeline|'
)
test "$pipeline_spans" = 'pipeline|add|121|126|127|130|133|142|121|143' ||
    fail 'pipeline spans changed'

# `??` binds inside the subject, so `|>` is the lowest-precedence boundary
# rather than an operator competing with it. The subject span covering
# `left ?? 4` is the whole of that claim.
coalescing_spans=$(
    "$temporary/observer" "$cases/pipeline_coalescing_subject.kofun" |
        grep '^pipeline|'
)
test "$coalescing_spans" = 'pipeline|add|129|138|139|142|145|154|129|155' ||
    fail 'coalescing pipeline subject did not bind `??` first'

# #1192: the same corpus on the direct-native and Wasm backends.
#
# Everything above measures one backend against a golden. What makes this
# section a *differential* is that it measures the other two against the same
# golden file, not against a copy — `source_order_int.stdout` is the artifact
# the C11 case already ran on, so a backend that disagreed with C11 in either
# the result or the observable order fails here without anyone having to
# restate what the right answer is.
#
# The golden carries both facts at once: `2` then `1` is the source order the
# call is written in, and `12` is the ABI vector in declaration order. A
# backend that evaluated in declaration order would still print `12` — only
# the first two lines separate it from a correct one.
for tool in node; do
    command -v "$tool" >/dev/null 2>&1 ||
        fail "the three-backend differential requires $tool"
done

backend_run() {
    case $1 in
        x86_64-linux) "$2" ;;
        wasm32) node "$root/bootstrap/wasm/run.mjs" "$2" ;;
    esac
}

agrees_with_c11() {
    stem=$1
    target=$2
    artifact="$temporary/$stem.$target"
    "$root/bin/kofun" build "$cases/$stem.kofun" -o "$artifact" \
        --target "$target" >"$temporary/$stem.$target.stdout" \
        2>"$temporary/$stem.$target.stderr" ||
        fail "$target did not build $stem: $(cat "$temporary/$stem.$target.stderr")"
    backend_run "$target" "$artifact" >"$temporary/$stem.$target.run"
    cmp "$cases/$stem.stdout" "$temporary/$stem.$target.run" ||
        fail "$target disagreed with the C11 golden for $stem"
}

# One shape executes on all three backends today: the all-Int labelled call.
# It is the only one that can be a differential at all -- the rest have no
# second executable side, which is what the refusals below record.
agrees_with_c11 source_order_int x86_64-linux
agrees_with_c11 source_order_int wasm32

# No backend may resolve a label at runtime. On C11 that is asserted against
# the generated source; here the artifacts are binaries, so the labels are
# looked for in the bytes that shipped.
for target in x86_64-linux wasm32; do
    if LC_ALL=C grep -a -E 'as_first|as_second' \
        "$temporary/source_order_int.$target" >/dev/null; then
        fail "$target shipped a call label in its artifact"
    fi
done

# Every other shape the merged C11 children deliver stops at exactly one
# named, source-located boundary per backend. Asserting the wording -- not
# merely that something failed -- is the point: each of these used to report
# the punctuation the parser wanted next, about a comma, a paren, or an
# argument list the author had written correctly.
refuses_on() {
    stem=$1
    target=$2
    expected=$3
    label=$4
    artifact="$temporary/refusal.$target"
    rm -f "$artifact"
    set +e
    "$root/bin/kofun" build "$cases/$stem.kofun" -o "$artifact" \
        --target "$target" >"$temporary/refusal.stdout" \
        2>"$temporary/refusal.stderr"
    refusal_status=$?
    set -e
    test "$refusal_status" -eq 1 ||
        fail "$label on $target did not refuse"
    test ! -e "$artifact" ||
        fail "$label on $target committed an artifact"
    test ! -s "$temporary/refusal.stdout" ||
        fail "$label on $target wrote stdout"
    test "$(cat "$temporary/refusal.stderr")" = "$expected" ||
        fail "$label on $target: $(cat "$temporary/refusal.stderr")"
}

# #1228's pipeline. `|>` is the grammar's lowest-precedence boundary, so both
# backends name it where an expression ends rather than where their own caller
# ran out of patience.
refuses_on pipeline_subject x86_64-linux \
    'kofun native: unsupported function Core at byte 127: a pipeline is specified by call-arguments v1 but not recognized by native Core' \
    'the pipeline'
refuses_on pipeline_subject wasm32 \
    'kofun wasm32: line 7: a pipeline is specified by call-arguments v1 but not recognized by wasm32 Core' \
    'the pipeline'

# #1191's trailing lambda. Both backends stop at the *declaration* it binds --
# a function-typed parameter -- which is the first thing either one cannot
# read, so that is what the refusal names.
refuses_on trailing_lambda x86_64-linux \
    'kofun native: unsupported function Core at byte 166: a function-typed parameter, which is what a trailing lambda binds, is specified by call-arguments v1 but not implemented by native Core' \
    'the trailing lambda'
refuses_on trailing_lambda wasm32 \
    'kofun wasm32: line 9: a function-typed parameter, which is what a trailing lambda binds, is specified by call-arguments v1 but not implemented by wasm32 Core' \
    'the trailing lambda'

# #1189's wider carriers, in three groups because the backends stop at three
# different places: the Optional suffix, the mixed Text/List[Int] parameter,
# and the `type` declaration a record or enum needs before any call is
# reached at all.
refuses_on reordered_optional x86_64-linux \
    'kofun native: unsupported function Core at byte 30: an Optional type is specified by call-arguments v1 but native Core has only Int and Text' \
    'the Optional carrier'
refuses_on reordered_optional wasm32 \
    'kofun wasm32: line 1: an Optional type is specified by call-arguments v1 but wasm32 Core has only Int' \
    'the Optional carrier'
refuses_on source_order_carriers x86_64-linux \
    'kofun native: unsupported function Core at byte 127: native Core Text helper parameters must have type Text' \
    'the Text/List[Int] carriers'
refuses_on source_order_carriers wasm32 \
    'kofun wasm32: line 6: wasm32 Core accepts only Int parameters' \
    'the Text/List[Int] carriers'
refuses_on source_order_wide x86_64-linux \
    'kofun native: unsupported function Core at byte 0: native Core does not support `type` declarations (records, enums and ADTs)' \
    'the enum and record carriers'
refuses_on source_order_wide wasm32 \
    'kofun wasm32: line 1: wasm32 Core does not support `type` declarations (records, enums and ADTs)' \
    'the enum and record carriers'

printf '%s\n' \
    'PASS: labelled calls bind fixed HIR slots and the Int/Text/List[Int]/Optional/enum/record C11 slice evaluates once in source order; take slots move once and refuse double transfer as E2S123; the expression-bodied trailing lambda binds the final parameter as a lifted address; the direct-call pipeline is one production whose spans are published, whose subject binds slot 0 ahead of the explicit arguments and is then counted, type-checked, and moved once into a take slot, and whose C11 lowering evaluates the subject first and exactly once before the explicit arguments; the chain is that one production iterated, left-associated, with every stage checked and lowered as a stage whose subject is the result of the stage before it, and no second temporary family; a binding whose initializer is a pipeline carries the declared result of the last stage and is checked against the slot it is later piped into; A trailing lambda may be written on a pipeline target: the lambda attaches to the call and the pipeline rewrite applies to the result, so the subject binds slot 0, the parenthesised arguments bind theirs in source order, and the lambda binds the final functional slot as a lifted address. A trailing lambda may take a block body: it is lifted exactly as the expression body is, and its statements are lowered by the walk that lowers a named function body, so `return` is an ordinary return and a local binding lives in the block scope of the lambda itself. The block body is recognized in the trailing position and only there. #882 retains bare/member pipeline forms and block-bodied lambdas outside the trailing position; a labelled call inside a lifted lambda lowers into that lambda, whose own prologue declares the fixed-slot carriers it reads, and a lexical/indirect target is refused under its own rule rather than as a slice of #882; the labelled Int call executes on direct-native and wasm32 against the same golden as C11, carrying no label into either artifact, and the pipeline, trailing lambda, Optional, Text/List[Int], and enum/record shapes each stop at one named source-located boundary per backend'
