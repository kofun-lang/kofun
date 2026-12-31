#!/usr/bin/env sh
set -eu

# The `pure fn` boundary (#1245): the source-level assertion that a function's
# already-inferred effect summary stays `pure`.
#
# `tests/conformance/effects/pure-io/run.sh` owns the inference this asserts.
# This gate owns the assertion: which programs it refuses, which it must leave
# exactly as they were, what the refusal names, and — in the last section —
# that each of those rules is load-bearing rather than decorative.

LC_ALL=C
export LC_ALL

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
CASES="$ROOT/tests/conformance/effects/pure-boundary"
CC=${CC:-cc}
WORK=${KOFUN_PURE_BOUNDARY_WORK:-"$ROOT/build/pure-boundary"}
SOURCE="$ROOT/bootstrap/stage2/compiler.c"
. "$ROOT/bootstrap/stage2/build.sh"
. "$ROOT/bootstrap/stage2/semantic-objects.sh"
ASSERT_CONTEXT='pure boundary'
. "$ROOT/tests/assertions/assert.sh"

fail() {
    printf '%s\n' "FAIL: pure boundary: $*" >&2
    exit 1
}

command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
command -v node >/dev/null 2>&1 || fail 'Node.js is required'
case $WORK in
    */pure-boundary|*/pure-boundary.*) ;;
    *) fail "work directory must end in pure-boundary[.suffix]: $WORK" ;;
esac
rm -rf "$WORK"
mkdir -p "$WORK/remap"

kofun_stage2_build "$ROOT" "$WORK/kofun-stage2"

# COMPILE STEM [OUTPUT-PREFIX] — the compile the CLI performs, into C. Leaves
# the diagnostic in $WORK/<prefix>.actual and the status in $compile_status.
compile() {
    compile_stem=$1
    compile_prefix=${2:-$1}
    compile_source=${3:-$CASES/$compile_stem.kofun}
    set +e
    "$WORK/kofun-stage2" \
        "$compile_source" \
        "$WORK/$compile_prefix.c" \
        "$WORK/$compile_prefix.ir" \
        "$WORK/$compile_prefix.tokens" \
        >"$WORK/$compile_prefix.actual" 2>"$WORK/$compile_prefix.internal"
    compile_status=$?
    set -e
    test ! -s "$WORK/$compile_prefix.internal" ||
        fail "$compile_stem wrote internal stderr"
}

# ------------------------------------------------------------------ positives
#
# The two programs the boundary must not touch: one that keeps its promise, and
# one that never made it.

for stem in accept identifier callable_argument_pure callable_labelled_io discarded_accept host_discard host_declared host_local_name host_module_print host_called_binding host_called_local host_print_local_value host_member_root; do
    compile "$stem"
    assert_num "$stem exit" "$compile_status" -eq 0
    assert_file_nonempty "$stem C output" "$WORK/$stem.c"
done

# `pure` outside a declaration is the identifier it always was. Running the
# program, rather than only compiling it, is what proves the call still calls
# the function and the binding still holds the value.
"$CC" -std=c11 -O2 -Wall -Wextra -Werror "$WORK/identifier.c" \
    -o "$WORK/identifier"
identifier_output=$("$WORK/identifier")
assert_eq 'pure as an identifier still computes' "$identifier_output" 42

# #1711. A `pure` function passed by name keeps its caller `pure`: the
# value-reference edge charges what the name reaches, and `double` reaches
# nothing. Running it is what proves the value still calls the function.
"$CC" -std=c11 -O2 -Wall -Wextra -Werror "$WORK/callable_argument_pure.c" \
    -o "$WORK/callable_argument_pure"
callable_output=$("$WORK/callable_argument_pure")
assert_eq 'a pure function passed by name still computes' \
    "$callable_output" 42

# #1730. A discarded pure result is refused, and every exemption is load
# bearing: the sanctioned `let _ =`, an io argument (`forward(noisy, 7)` and
# `twice(noisy(3))`), a call through a callable parameter, and a callee with
# an `edit` parameter all still compile. Running the program is what proves the
# accepted statements still do their work: the io arguments print, and the
# mutable borrow writes.
"$CC" -std=c11 -O2 -Wall -Wextra -Werror "$WORK/discarded_accept.c" \
    -o "$WORK/discarded_accept"
discarded_output=$("$WORK/discarded_accept")
assert_eq 'accepted discards keep their effects' \
    "$discarded_output" '7
7
3
42'

# #1831. A parameter and a local that are spelled like roots are the program's
# own bindings. Running the program is what proves `len(args)` and
# `len(read_text)` still read those values: 2 and 3.
"$CC" -std=c11 -O2 -Wall -Wextra -Werror "$WORK/host_local_name.c" \
    -o "$WORK/host_local_name"
local_name_output=$("$WORK/host_local_name")
assert_eq 'a local spelled like a root is the local' "$local_name_output" 5

# #1870. A callable parameter and a block-local function value spelled like a
# root are the program's own callables, and calling them reads nothing.
# Running both programs is what proves each call still calls the binding.
"$CC" -std=c11 -O2 -Wall -Wextra -Werror "$WORK/host_called_binding.c" \
    -o "$WORK/host_called_binding"
called_binding_output=$("$WORK/host_called_binding")
assert_eq 'a callable parameter spelled like a root is the parameter' \
    "$called_binding_output" 8
"$CC" -std=c11 -O2 -Wall -Wextra -Werror "$WORK/host_called_local.c" \
    -o "$WORK/host_called_local"
called_local_output=$("$WORK/host_called_local")
assert_eq 'a local function value spelled like a root is the local' \
    "$called_local_output" '8
0'

# ------------------------------------------------------------------ negatives
#
# Each case names the shape it pins. The goldens carry the whole message
# because the callee it names is the part a reader acts on, and a message that
# said only "this is io" would pass a check for the code alone.
#
# The next five are precedence, position, and spelling rather than
# reachability: a violated boundary must not answer for a fault that is
# diagnosed earlier, the annotation must not be accepted where an effect cannot
# be asserted, and `io` in the same position stays the unknown modifier it was.
#
# The `callable_` cases are #1711: a function value is charged where it is
# created. `callable_argument` passes an io function by name and
# `callable_root` passes the root itself; both are refused. `callable_unused`
# is the deliberate over-approximation: the receiver never calls the value,
# and naming it is refused anyway. `callable_lambda` is the control the edge
# did not change -- a let-bound lambda's body call was already the enclosing
# function's. A name passed under an undeclared external label is still
# unbound. The accepted case callable_labelled_io below checks the edge
# for a declared callable label. Returning a function by name, binding it
# to a local or a module name, and storing it in a field remain refused.
#
# `host_member` is #1868: `"victim.txt".read_text()` in a `pure fn`. The name
# after the dot is still not charged, so the answer is lowering's E2S32 naming
# the member, not E2S176. Until #1868 the call was dropped and the program
# compiled.

negatives='
direct:E2S176
one_hop:E2S176
multi_hop:E2S176
back_edge:E2S176
self_recursive:E2S176
mutual:E2S176
unknown_call:E2S16
authority_precedence:E353
annotated_type:E2S33
annotated_parameter:E2S164
annotated_expression:E2S35
io_annotation:E2S33
callable_argument:E2S176
callable_root:E2S176
callable_unused:E2S176
callable_lambda:E2S176
callable_return:E2S35
callable_alias:E2S35
callable_labelled:E2S35
callable_module:E2S159
callable_field:E2S32
discarded_pure:E2S223
discarded_precedence:E353
discarded_unit:E2S15
host_write:E2S176
host_read:E2S176
host_stream:E2S176
host_stat:E2S176
host_through:E2S176
host_both:E2S176
host_argument:E2S218
host_value:E2S35
host_called_shadow_real:E2S176
host_called_local_outer:E2S176
host_field_label:E2S176
host_loop:E2S176
host_lambda:E2S176
host_cycle:E2S176
host_member:E2S32
member_pipeline:E2S158
member_value:E2S102
'

previous_ifs=$IFS
IFS='
'
for entry in $negatives; do
    test -n "$entry" || continue
    IFS=$previous_ifs
    stem=${entry%%:*}
    code=${entry#*:}
    compile "$stem"
    assert_num "$stem exit" "$compile_status" -eq 1
    cmp "$CASES/$stem.stderr" "$WORK/$stem.actual" ||
        fail "$stem: diagnostic differs from its golden"
    assert_grep "$stem code" -F "error[$code]:" "$WORK/$stem.actual"
    assert_absent "$stem C output" "$WORK/$stem.c"
    IFS='
'
done
IFS=$previous_ifs

# The value rule rests on one fact about eleven roots: a root other than
# `print`, spelled as a bare value that the program does not bind, is refused as
# an unknown lexical binding. One fixture names one root. Reading the table
# makes every root, and any added later, face the same check, in the position
# `host_value` uses.
value_roots=$(awk -F '\t' '!/^#/ && $2 == "host" && $1 != "print" { print $1 }' \
    "$ROOT/spec/effects/host-roots-v1.tsv")
test -n "$value_roots" || fail 'no host root other than print in the table'
value_count=0
for value_root in $value_roots; do
    sed "s/read_text/$value_root/" "$CASES/host_value.kofun" \
        >"$WORK/value-$value_root.kofun"
    compile "value-$value_root" "value-$value_root" \
        "$WORK/value-$value_root.kofun"
    assert_num "value $value_root exit" "$compile_status" -eq 1
    assert_grep "value $value_root diagnostic" \
        -F "error[E2S35]: unknown lexical binding \`$value_root\`" \
        "$WORK/value-$value_root.actual"
    value_count=$((value_count + 1))
done
assert_num 'every host root but print was tried as a value' \
    "$value_count" -ge 11

# ---------------------------------------------------------------- determinism
#
# Reordering declarations moves the annotated function, so its byte offset
# moves with it; nothing else about the refusal may. Comparing the two
# messages with the offset removed is what distinguishes "the same answer in a
# different place" from "a different answer".

compile order_a
assert_num 'order_a exit' "$compile_status" -eq 1
compile order_b
assert_num 'order_b exit' "$compile_status" -eq 1
sed 's/ at byte [0-9]*$//' "$WORK/order_a.actual" >"$WORK/order_a.normalized"
sed 's/ at byte [0-9]*$//' "$WORK/order_b.actual" >"$WORK/order_b.normalized"
cmp "$WORK/order_a.normalized" "$WORK/order_b.normalized" ||
    fail 'reordering the declarations changed the refusal'
assert_grep 'reordered refusal still names the callee' \
    -F 'reaches `print` through `first`' "$WORK/order_a.normalized"

# The same source under a different absolute path, and the same source twice.
cp "$CASES/one_hop.kofun" "$WORK/remap/input.kofun"
compile one_hop remapped "$WORK/remap/input.kofun"
assert_num 'remapped exit' "$compile_status" -eq 1
cmp "$WORK/one_hop.actual" "$WORK/remapped.actual" ||
    fail 'the refusal depends on the checkout path'
compile one_hop repeated
cmp "$WORK/one_hop.actual" "$WORK/repeated.actual" ||
    fail 'the refusal is not reproducible'

# O0 and O2 are the same compiler; a boundary that answered differently under
# one of them would be reading uninitialized state rather than the program.
"$CC" -std=c11 -O0 -w "$SOURCE" -o "$WORK/kofun-stage2-O0"
set +e
"$WORK/kofun-stage2-O0" "$CASES/one_hop.kofun" \
    "$WORK/o0.c" "$WORK/o0.ir" "$WORK/o0.tokens" >"$WORK/o0.actual" 2>&1
o0_status=$?
set -e
assert_num 'O0 exit' "$o0_status" -eq 1
cmp "$WORK/one_hop.actual" "$WORK/o0.actual" ||
    fail 'the refusal depends on the optimization level'

# --------------------------------------------------------- the inferred facts
#
# What an accepted program publishes, unchanged. `total` is annotated and
# `pure`, `logger` reaches the root and is inferred `io` without being refused,
# and every function carries exactly one effect fact — criteria 1 and 3.
#
# There is no published *boundary* fact, and that is a scope reduction rather
# than an omission. #1245 asks for one; typed-sidecar v1 cannot carry it. A
# fact kind, a public reason, and a node kind each live in
# `bootstrap/stage2/semantic_events.h`, the v1 schema, or
# `semantic-events-v1.md` — all three frozen by
# `spec/concurrency/scoped-captures-v1/v1.sha256`, whose contract states that
# no v1 file is extended in place. The query below is the interface a consumer
# uses instead, and the fact belongs to a typed-sidecar version bump.

kofun_stage2_semantic_inputs "$ROOT" main
"$CC" -std=c11 -O2 -g -Wall -Wextra -Werror -pedantic \
    -I"$ROOT/bootstrap/stage2" \
    "$KOFUN_STAGE2_SEMANTIC_PRODUCER_INPUT" \
    "$KOFUN_STAGE2_SEMANTIC_EVENTS_INPUT" \
    "$KOFUN_STAGE2_SEMANTIC_SHA256_INPUT" \
    -o "$WORK/kofun-stage2-semantic-events"

"$WORK/kofun-stage2-semantic-events" \
    "$CASES/accept.kofun" src/accept.kofun "$WORK/accept.kse" 1
node "$ROOT/tooling/typed-sidecar/emit-stage2.mjs" \
    "$WORK/accept.kse" "$WORK/accept.json" "$CASES/accept.kofun"
node "$ROOT/spec/typed-sidecar/validate.mjs" validate "$WORK/accept.json" \
    >/dev/null
node "$CASES/report.mjs" "$WORK/accept.json" "$CASES/accept.kofun" \
    >"$WORK/accept.report"
cmp "$CASES/accept.expected" "$WORK/accept.report" ||
    fail 'the published effect facts changed'

# A named function contributes a may-call edge in both kinds of slot.
# The positional double is pure. The labelled noisy makes relay and main io.
# #1947. A unit that declares print and read_text publishes only pure
# functions here. Both identifiers resolve to the unit's own declarations.
# #1950. Passing a module constant called print keeps sample pure.
# The print statement in main still reaches the builtin.
for stem in callable_argument_pure callable_labelled_io host_declared host_module_print; do
    "$WORK/kofun-stage2-semantic-events" \
        "$CASES/$stem.kofun" "src/$stem.kofun" "$WORK/$stem.kse" 1
    node "$ROOT/tooling/typed-sidecar/emit-stage2.mjs" \
        "$WORK/$stem.kse" "$WORK/$stem.json" "$CASES/$stem.kofun"
    node "$ROOT/spec/typed-sidecar/validate.mjs" validate \
        "$WORK/$stem.json" >/dev/null
    node "$CASES/report.mjs" "$WORK/$stem.json" "$CASES/$stem.kofun" \
        >"$WORK/$stem.report"
    cmp "$CASES/$stem.expected" "$WORK/$stem.report" ||
        fail "$stem changed its published effects"
done

# #1870. The callable parameter spelled `args` publishes what the boundary
# accepted: `apply` and `quiet` are `pure`. The producer resolves the spelling
# from the same scope HIR, so the fact and the boundary cannot disagree.
"$WORK/kofun-stage2-semantic-events" \
    "$CASES/host_called_binding.kofun" src/host_called_binding.kofun \
    "$WORK/host_called_binding.kse" 1
node "$ROOT/tooling/typed-sidecar/emit-stage2.mjs" \
    "$WORK/host_called_binding.kse" "$WORK/host_called_binding.json" \
    "$CASES/host_called_binding.kofun"
node "$ROOT/spec/typed-sidecar/validate.mjs" validate \
    "$WORK/host_called_binding.json" >/dev/null
node "$CASES/report.mjs" "$WORK/host_called_binding.json" \
    "$CASES/host_called_binding.kofun" >"$WORK/host_called_binding.report"
cmp "$CASES/host_called_binding.expected" \
    "$WORK/host_called_binding.report" ||
    fail 'the published effect facts of a shadowed root changed'

# #1871. Every member is `local` today, so a `pure fn` that calls
# `Decimal.parse` keeps its promise. Running it is what proves the members
# still compute: 2 plus the length of "1.5".
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -I"$ROOT/bootstrap/stage2" \
    "$WORK/host_member_root.c" -o "$WORK/host_member_root"
member_root_output=$("$WORK/host_member_root")
assert_eq 'a local member keeps a pure function pure' "$member_root_output" 5

# The same program through the other compile pipeline. `semantic_producer.c`
# calls `stage2_compile_outcome`, the copy of the pipeline behind
# `KOFUN_STAGE2_AUTHORITY_API` that the CLI never takes, so a boundary wired
# into one and not the other would make `kofun run` and `kofun check
# --emit-typed-sidecar` answer differently about one source. Byte equality
# with the CLI's golden is what refuses that.
set +e
"$WORK/kofun-stage2-semantic-events" \
    "$CASES/one_hop.kofun" src/one_hop.kofun "$WORK/one_hop.kse" 1 \
    >"$WORK/one_hop.producer" 2>"$WORK/one_hop.producer.internal"
producer_status=$?
set -e
assert_num 'producer exit for a refused boundary' "$producer_status" -eq 1
cmp "$CASES/one_hop.stderr" "$WORK/one_hop.producer" ||
    fail 'the two compile pipelines disagree about the boundary'
# And a refused program fabricates no effect facts, which is the existing
# "inference runs only after a successful compilation" rule holding.
if grep -a 'effect-io-' "$WORK/one_hop.kse" >/dev/null 2>&1; then
    fail 'a refused program published an effect fact'
fi

# Check value-reference and discarded-result refusals through the producer.
# Its diagnostics must match the CLI even when an authority error takes precedence.
for stem in callable_argument callable_root discarded_pure discarded_precedence; do
    set +e
    "$WORK/kofun-stage2-semantic-events" \
        "$CASES/$stem.kofun" "src/$stem.kofun" "$WORK/$stem.kse" 1 \
        >"$WORK/$stem.producer" 2>"$WORK/$stem.producer.internal"
    producer_status=$?
    set -e
    assert_num "producer exit for $stem" "$producer_status" -eq 1
    cmp "$CASES/$stem.stderr" "$WORK/$stem.producer" ||
        fail "the two compile pipelines disagree about $stem"
    assert_not_grep "refused $stem publishes no effect fact" -a 'effect-io-' "$WORK/$stem.kse"
done

# ------------------------------------------------------------------ mutations
#
# The rules above, proved by removing them. Each mutation rebuilds the compiler
# with one behaviour changed and requires a named fixture to stop answering the
# way its golden says. A gate that only reads the good path cannot tell whether
# the bad one is still refused, and every one of these has a plausible-looking
# wrong version.

mutate() {
    mutate_label=$1
    mutate_expression=$2
    sed "$mutate_expression" "$SOURCE" >"$WORK/mutant-$mutate_label.mutated"
    if cmp -s "$SOURCE" "$WORK/mutant-$mutate_label.mutated"; then
        assert_fail "mutation $mutate_label changed nothing"
    fi
    # The seed includes two neighbours by paths relative to its own directory.
    # A mutant compiled out of the work directory has to be told where they
    # are: `-I` answers the sibling, and the one parent-relative path is
    # rewritten. Both are done after the comparison above, so neither can stand
    # in for a mutation that changed nothing.
    sed 's|"\.\./\.\./unicode/|"'"$ROOT"'/unicode/|' \
        "$WORK/mutant-$mutate_label.mutated" >"$WORK/mutant-$mutate_label.c"
    "$CC" -std=c11 -O0 -w -I"$ROOT/bootstrap/stage2" \
        "$WORK/mutant-$mutate_label.c" -o "$WORK/mutant-$mutate_label"
}

# The mutant must stop answering the way the golden says for one named fixture.
mutant_disagrees() {
    mutant_label=$1
    mutant_stem=$2
    set +e
    "$WORK/mutant-$mutant_label" "$CASES/$mutant_stem.kofun" \
        "$WORK/mutant-$mutant_label-$mutant_stem.c" \
        "$WORK/mutant-$mutant_label-$mutant_stem.ir" \
        "$WORK/mutant-$mutant_label-$mutant_stem.tokens" \
        >"$WORK/mutant-$mutant_label-$mutant_stem.actual" 2>&1
    mutant_status=$?
    set -e
    if test -f "$CASES/$mutant_stem.stderr"; then
        if cmp -s "$CASES/$mutant_stem.stderr" \
            "$WORK/mutant-$mutant_label-$mutant_stem.actual"
        then
            assert_fail \
                "mutation $mutant_label left $mutant_stem answering identically"
        fi
    elif test "$mutant_status" -eq 0; then
        assert_fail "mutation $mutant_label left $mutant_stem accepted"
    fi
}

# The mutant must still answer exactly as the golden says for one named
# fixture. Paired with the line above it, this separates "the rule fires" from
# "the rule fires on everything".
mutant_agrees() {
    agree_label=$1
    agree_stem=$2
    set +e
    "$WORK/mutant-$agree_label" "$CASES/$agree_stem.kofun" \
        "$WORK/agree-$agree_label-$agree_stem.c" \
        "$WORK/agree-$agree_label-$agree_stem.ir" \
        "$WORK/agree-$agree_label-$agree_stem.tokens" \
        >"$WORK/agree-$agree_label-$agree_stem.actual" 2>&1
    agree_status=$?
    set -e
    if test -f "$CASES/$agree_stem.stderr"; then
        cmp -s "$CASES/$agree_stem.stderr" \
            "$WORK/agree-$agree_label-$agree_stem.actual" ||
            assert_fail \
                "mutation $agree_label also changed $agree_stem"
    else
        test "$agree_status" -eq 0 ||
            assert_fail "mutation $agree_label also refused $agree_stem"
    fi
}

# Enforcement itself. Returning `ok` unconditionally is the shape this slice
# started as -- an annotation that parses and is never checked -- and every
# refusal below it disappears.
mutate no-enforcement \
    's/^    char \*boundary = pure_boundary_violation(source, roots, "E2S176");$/    char *boundary = owned_text("ok");/'
mutant_disagrees no-enforcement direct
mutant_disagrees no-enforcement one_hop

# The annotation test. Treating every declaration as annotated refuses the
# programs that never made the promise, which is the widening that would break
# every existing source.
mutate annotation-ignored \
    's/^        if (annotated_here \&\& strstr(io_set, key.data) != NULL) {$/        if (strstr(io_set, key.data) != NULL) {/'
mutant_disagrees annotation-ignored accept
mutant_agrees annotation-ignored direct

# The io root. Without it nothing is io, so a `pure` function that prints is
# accepted -- the mutation that makes the analysis run and mean nothing.
mutate no-root \
    's/^        if (strstr(source, spelled) != NULL \&\&$/        if (false \&\& strstr(source, spelled) != NULL \&\&/'
mutant_disagrees no-root direct

# Transitivity. One round of the io set settles a program whose callees are
# declared before their callers; `back_edge` declares them after, so a single
# round leaves the annotated function looking pure.
mutate single-round \
    's/^    for (int64_t round = 0; round <= bound; ++round) {$/    for (int64_t round = 0; round < 1; ++round) {/'
mutant_disagrees single-round back_edge
mutant_agrees single-round one_hop

# The value-reference edge (#1711). Without it a function passed by name is
# invisible to the call graph, so `quiet` handing `noisy` to `apply` is
# accepted. Handing over `print` then reaches lexical resolution (E2S35)
# instead of the boundary (E2S176). Ordinary call edges survive.
mutate no-value-edge \
    's/^    return call_argument_position(source, cursor);$/    (void)source; (void)cursor; return false;/'
mutant_disagrees no-value-edge callable_argument
mutant_disagrees no-value-edge callable_root
mutant_disagrees no-value-edge callable_unused
mutant_agrees no-value-edge one_hop
mutant_agrees no-value-edge callable_lambda
mutant_agrees no-value-edge callable_argument_pure

# The explanation. The edge alone refuses `callable_argument`, but a refusal
# that cannot say which name carried the effect says `through ``` -- the value
# reference has to count as the forcing callee as well as the edge.
mutate no-value-callee \
    's/^                names_function_value(source, cursor)) {$/                false) {/'
mutant_disagrees no-value-callee callable_argument
mutant_agrees no-value-callee one_hop

# Precedence. Running the boundary before the authority check answers with the
# effect for a program whose carrier misuse is diagnosed first.
mutate boundary-first \
    's/^        char \*authority_check = validate_authority_uses(source);$/        char *authority_check = validate_pure_annotations(source);/'
mutant_disagrees boundary-first authority_precedence

# #1730. The discard refusal and its two exemptions, each removed. Disabling
# the query accepts the program DD-042 refuses; ignoring the `edit` parameter
# refuses a program that writes through a borrow; ignoring argument summaries
# refuses two programs whose arguments print.
mutate no-discard-enforcement \
    's/^    if (lexical_callee) return owned_text("");$/    return owned_text("");/'
mutant_disagrees no-discard-enforcement discarded_pure

mutate discard-ignores-edit \
    's/^        bool edit = strcmp(mode, "edit") == 0;$/        bool edit = false;/'
mutant_disagrees discard-ignores-edit discarded_accept

mutate discard-ignores-arguments \
    's/^        refused = discarded_arguments_are_pure(.*);$/        refused = true;/'
mutant_disagrees discard-ignores-arguments discarded_accept

# #1831. The root set is every host builtin. A root is charged where it is
# called, and a root other than `print` is not charged where it is only
# spelled as a value: the front end refuses an unbound name, and a name the
# program binds is its own. Dropping one root accepts the program that reaches
# it while every other refusal survives, charging a declared function as the
# builtin refuses a program that never reaches the host, and charging every
# spelled value as a root refuses an unbound root passed as a value with E2S176
# where E2S35 belongs. A local named `args` no longer witnesses that last rule:
# since #1870 scope HIR resolves it to the local first, so it stays accepted
# under the mutation, and the `#1870` mutations below prove that resolution.
mutate host-root-dropped \
    '/^    "write_text",$/d'
mutant_disagrees host-root-dropped host_write
mutant_agrees host-root-dropped host_read
mutant_agrees host-root-dropped direct

mutate host-root-ignores-declaration \
    's/^            function_start_named(source, name) < 0) {$/            true) {/'
mutant_disagrees host-root-ignores-declaration host_declared

mutate host-value-charges-every-root \
    's/^    if (names_other_root_value(source, cursor)) return false;$/    if (false) return false;/'
mutant_agrees host-value-charges-every-root host_local_name
mutant_disagrees host-value-charges-every-root host_value
mutant_agrees host-value-charges-every-root host_write
mutant_agrees host-value-charges-every-root callable_root

# #1870. A root's spelling is resolved before it is charged, and each half of
# that is load-bearing. Ignoring the marks refuses the two programs whose
# callables are spelled like roots, and makes the shadowed refusal name
# `apply`, which reads nothing, instead of `count`. Never building scope HIR at
# the boundary refuses the parameter case the same way. Marking every spelling
# as lexical accepts the two programs whose real `args()` call has to stay the
# root.
mutate lexical-use-ignored \
    's/^    snprintf(key, sizeof(key), "|@%lld|", (long long)cursor);$/    snprintf(key, sizeof(key), "|@never|");/'
mutant_disagrees lexical-use-ignored host_called_binding
mutant_disagrees lexical-use-ignored host_called_local
mutant_disagrees lexical-use-ignored host_called_shadow_real
mutant_agrees lexical-use-ignored host_called_local_outer
mutant_agrees lexical-use-ignored host_field_label
mutant_agrees lexical-use-ignored host_local_name

mutate no-boundary-scope \
    's/^                found = after >= length || !token_equal(source, after, "(");$/                found = false;/'
mutant_disagrees no-boundary-scope host_called_binding
mutant_agrees no-boundary-scope host_field_label

mutate every-spelling-lexical \
    "s/^                bool lexical_spelling = binding\\[0\\] != '\\\\0';\$/                bool lexical_spelling = true;/"
mutant_disagrees every-spelling-lexical host_called_shadow_real
mutant_disagrees every-spelling-lexical host_field_label
mutant_agrees every-spelling-lexical host_called_binding

# #1871 (D4). No member is a root today, so the member charge is proved by
# making one. Both halves get `Decimal.parse` appended to their host-root
# table. Each must then refuse `host_member_root` with E2S176 naming the
# member, with the same message, while the unmutated compiler accepts it
# (above, and in both halves through `callable-purity`'s pair check).
mutate member-root-charged \
    's/^    "stage2_same_file",$/    "stage2_same_file",\n    "Decimal.parse",/'
set +e
"$WORK/mutant-member-root-charged" "$CASES/host_member_root.kofun" \
    "$WORK/member-root-c.c" "$WORK/member-root-c.ir" \
    "$WORK/member-root-c.tokens" >"$WORK/member-root-c.actual" 2>&1
member_root_c_status=$?
set -e
assert_num 'the C mutant refuses a member root' "$member_root_c_status" -eq 1
assert_grep 'the C mutant names the member root' \
    -F 'reaches `Decimal.parse` directly' "$WORK/member-root-c.actual"
sed 's/^    if index == 11 { return "stage2_same_file" }$/    if index == 11 { return "stage2_same_file" }\n    if index == 12 { return "Decimal.parse" }/' \
    "$ROOT/bootstrap/stage2/compiler.kofun" >"$WORK/mutant-member-root.kofun"
if cmp -s "$ROOT/bootstrap/stage2/compiler.kofun" \
    "$WORK/mutant-member-root.kofun"; then
    assert_fail 'the Kofun member-root mutation changed nothing'
fi
set +e
node "$CASES/kofun-outcome.mjs" "$ROOT" "$WORK/mutant-member-root.kofun" \
    "$CASES/host_member_root.kofun" "$WORK/member-root-kofun" \
    >"$WORK/member-root-kofun.actual" 2>&1
member_root_kofun_status=$?
set -e
assert_num 'the Kofun mutant refuses a member root' \
    "$member_root_kofun_status" -eq 1
cmp "$WORK/member-root-c.actual" "$WORK/member-root-kofun.actual" ||
    fail 'the two halves refuse a member root differently'

printf '%s\n' \
    'PASS: direct, one-hop, multi-hop, back-edge, self- and mutually recursive boundaries are refused' \
    'PASS: a function or the root passed by name is charged to its caller; every other function-value route is refused' \
    'PASS: unannotated, unresolved, and identifier uses of `pure` are unchanged' \
    'PASS: the refusal survives reordering, remapping, repetition, and O0/O2' \
    'PASS: an accepted program keeps its inferred effect facts and both pipelines agree' \
    'PASS: a discarded pure result is refused; `let _`, io arguments, callable parameters, and edit callees are exempt' \
    'PASS: ten mutations of the boundary and the discard rule are each caught by a named fixture' \
    'PASS: every host builtin is a root where it is called; a declared function, a parameter or a local of the same name is not; each is caught by a named fixture' \
    'PASS: a root spelled by a callable parameter or a local is resolved by scope HIR before it is charged; a real call beside it stays the root; three mutations prove it' \
    'PASS: a static member is charged as a root once its row is host, in both halves; the member pipeline and value forms stay refused'
