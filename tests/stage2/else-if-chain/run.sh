#!/bin/sh
set -eu

# Statement-position `else if` chains (#1174).
#
# Before this slice the lowering required `{` immediately after `else`, so a
# second `if` there was `E2S18` rather than a chain, and every multi-way
# branch had to be hand-nested — including the binary search shipped as
# `examples/coding_interview.kofun`.
#
# The chain is emitted iteratively: each link goes inside the previous link's
# `else`. That structure is not a style choice, it is what makes
# `spec/semantics.md`'s rule true —
#
#   "A branch that is not taken evaluates neither its body nor a later
#    `else if` condition."
#
# and it is the one property here that a reader cannot confirm by looking at
# the output of a working program. So it is gated by consequence rather than
# by inspection: the pair below puts a *trapping* index in a later condition
# and requires the trap to happen in exactly one of the two runs.

root=$(CDPATH= cd -- "$(dirname "$0")/../../.." && pwd)
fixtures="$root/tests/stage2/else-if-chain"
work=${TMPDIR:-/tmp}/kofun-stage2-else-if-chain.$$
trap 'rm -rf "$work"' EXIT HUP INT TERM
mkdir -p "$work"
ASSERT_CONTEXT='stage2 else-if chains'
. "$root/tests/assertions/assert.sh"

KOFUN="$root/bin/kofun"
CC=${CC:-cc}
. "$root/bootstrap/stage2/build.sh"
COMPILER="$work/kofun-stage2"
kofun_stage2_build "$root" "$COMPILER"

# Compile outside the timeout. Only a nonterminating generated loop needs
# a backstop. The caller checks rc, out, err and any side effects in its
# own directory, even when the program is expected to fail.
run_condition_program() {
    if test "$2" = -O0 && test -n "${NIX_HARDENING_ENABLE:-}"; then
        NIX_HARDENING_ENABLE=$(printf ' %s \n' "$NIX_HARDENING_ENABLE" |
            sed 's/ fortify / /g; s/ fortify3 / /g')
        export NIX_HARDENING_ENABLE
    fi
    "$CC" -std=c11 "$2" -Wall -Wextra -Werror -pedantic "$1" -o program
    rc=0
    timeout 10 ./program >out 2>err || rc=$?
}

run_case() {
    stem=$1
    set +e
    timeout 120 "$KOFUN" run "$fixtures/$stem.kofun" \
        >"$work/$stem.stdout" 2>"$work/$stem.stderr"
    status=$?
    set -e
    test "$status" -ne 124 ||
        fail "$stem did not terminate within 120s"
}

# ------------------------------------------------------------------ accepted
# A ladder with a trailing else, a chain without one, links that return with
# the chain not final, and a chain nested inside a loop.
run_case chain
assert_num "chain exit status" "$status" -eq 0
assert_file_empty "chain stderr" "$work/chain.stderr"
cmp "$fixtures/chain.stdout" "$work/chain.stdout"

# Stated here as well as pinned, so a reader can check the ladder without
# opening the golden: five scores descend through every link.
assert_grep "the grading ladder reaches its last link" \
    -Fqx -e "0" "$work/chain.stdout"
assert_grep "a chain with no trailing else falls through" \
    -Fqx -e "-1" "$work/chain.stdout"

# ------------------------------------------------- the short-circuit rule
# Same program twice, differing only in which branch is taken. The later
# condition indexes far outside a three-element list.
#
# First branch taken: the trapping condition must never be evaluated.
run_case short_circuit_taken
assert_num "short-circuit taken exit status" "$status" -eq 0
assert_file_empty "short-circuit taken stderr" "$work/short_circuit_taken.stderr"
cmp "$fixtures/short_circuit_taken.stdout" "$work/short_circuit_taken.stdout"

# First branch not taken: the same condition must now be evaluated, and trap.
# Without this half, a lowering that never evaluated later conditions at all
# would pass the half above.
run_case short_circuit_reached
assert_num "short-circuit reached exit status" "$status" -eq 1
assert_file_empty "short-circuit reached stdout" "$work/short_circuit_reached.stdout"
cmp "$fixtures/short_circuit_reached.stderr" "$work/short_circuit_reached.stderr"

# ------------------------------------------------------- value position (#1679)
# A `let` initialiser and a `return` value carry the same chain, and the whole
# construct is the initialiser rather than a run of statements.
run_case value_chain
assert_num "value chain exit status" "$status" -eq 0
assert_file_empty "value chain stderr" "$work/value_chain.stderr"
cmp "$fixtures/value_chain.stdout" "$work/value_chain.stdout"

# The value-position twin of the short-circuit pair above.
run_case value_chain_taken
assert_num "value chain taken exit status" "$status" -eq 0
assert_file_empty "value chain taken stderr" "$work/value_chain_taken.stderr"
cmp "$fixtures/value_chain_taken.stdout" "$work/value_chain_taken.stdout"

run_case value_chain_reached
assert_num "value chain reached exit status" "$status" -eq 1
assert_file_empty "value chain reached stdout" "$work/value_chain_reached.stdout"
cmp "$fixtures/value_chain_reached.stderr" "$work/value_chain_reached.stderr"

# Both halves of the pair must agree on the chain's extent, not only on the
# program's output. The binding golden pins the measured end of `band` at the
# chain's closing brace, which the old token-end fallback read as the `if`.
node "$root/tests/conformance/result-propagation/pair.mjs" \
    "$COMPILER" "$work/pair" \
    "$fixtures/value_chain.kofun" \
    "$fixtures/value_chain_taken.kofun" \
    "$fixtures/value_chain_reached.kofun"
"$COMPILER" --emit-scope-hir "$fixtures/value_chain.kofun" \
    "$work/value_chain.scope-hir" >"$work/value_chain.scope-stdout"
test ! -s "$work/value_chain.scope-stdout" ||
    fail 'value chain scope HIR was refused'
grep '^binding|' "$work/value_chain.scope-hir" \
    >"$work/value_chain.bindings"
cmp "$fixtures/value_chain.bindings" "$work/value_chain.bindings" ||
    fail 'value chain binding extents differ from their golden'

# #1844. Failure within *one* comparison operand stops later arguments
# and the callee as well as the other operand and the selected branch.
order="$work/ordered"
mkdir -p "$order"
while read -r case_name expression; do
    for side in left right; do
        if test "$side" = left; then
            predicate="$expression == 0"
        else
            predicate="0 == $expression"
        fi
        cat >"$order/${case_name}_$side.kofun" <<EOF
fn trap() -> Int { write_text("first", "hit") return 1 // 0 }
fn earlier() -> Int { write_text("earlier", "hit") return 1 }
fn later() -> Int { write_text("later", "hit") return 2 }
fn plus(a: Int, b: Int) -> Int { write_text("callee", "hit") return a + b }
fn main() -> Int {
    if $predicate { write_text("then", "hit") } else { write_text("else", "hit") }
    return 0
}
EOF
    done
done <<'CASES'
first_arg plus(trap(), later())
second_arg plus(earlier(), trap())
nested -plus(1, plus(trap(), later()))
product (1 // 0 + later())
overflow 9223372036854775807 + 1 + later()
CASES
cat >"$order/ordered.kofun" <<'EOF'
fn mark(x: Int) -> Int { print(x) return x }
fn join(a: Int, b: Int) -> Int { print(3) return a * 10 + b }
fn main() -> Int {
    if join(mark(1), mark(2)) == mark(4) * 3 { print(5) }
    if -join(mark(6), mark(7)) + 70 == 3 { print(8) }
    if 10 - 6 // 2 * 3 + 2 % 2 == 1 { print(9) }
    let mut i = 0
    while mark(10 + i) - 10 < 1 { i = i + 1 }
    return 0
}
EOF
printf '%s\n' 1 2 3 4 5 6 7 3 8 9 10 11 >"$order/trace"
node "$root/tests/conformance/callable-purity/pair.mjs" "$COMPILER" \
    "$order/pair" "$order"/*.kofun
# Delete only the first argument's guard in a private copy. It must build,
# fail with the same status and now write the second argument's marker.
sed '/int64_t kofun_argument_[0-9]* = kofun_fn_trap();/ {
    n
    /if (kofun_failed) return /d
}' "$order/pair/c/first_arg_left.c" >"$order/mutant.c"
for opt in -O0 -O2; do
    for source in "$order/pair/c"/*.c "$order/mutant.c"; do
        case_name=$(basename "$source" .c)
        run="$order/$case_name.$opt"
        mkdir "$run"
        (
            cd "$run"
            run_condition_program "$source" "$opt"
            if test "$case_name" = ordered; then
                assert_num "$opt ordered exit" "$rc" -eq 0
                assert_file_empty "$opt ordered stderr" err
                cmp "$order/trace" out
                exit 0
            fi
            assert_num "$case_name exit" "$rc" -eq 1
            assert_file_empty "$case_name stdout" out
            assert_num "$case_name diagnostic count" "$(wc -l <err)" -eq 1
            assert_grep "$case_name diagnostic" -F 'error[R010]' err
            for marker in first earlier later callee then else; do
                case "$case_name:$marker" in
                    first_arg_*:first|nested_*:first|second_arg_*:first|second_arg_*:earlier|mutant:first|mutant:later)
                        test -s "$marker" || fail "$case_name lost $marker" ;;
                    *) assert_absent "$case_name wrote $marker" "$marker" ;;
                esac
            done
        )
    done
done
echo 'PASS: Int comparison operands run once in source order and stop on failure'

# `else` with no `if` and no block stays a refusal; the chain admitted one
# specific token after `else`, not anything.
cat >"$work/bare_else.kofun" <<'FIXTURE'
fn main() -> Int {
    if false {
        print(1)
    } else print(2)
    return 0
}
FIXTURE
set +e
timeout 120 "$KOFUN" run "$work/bare_else.kofun" \
    >"$work/bare_else.stdout" 2>"$work/bare_else.stderr"
bare_else_status=$?
set -e
# 1, not the 3 an unsupported *statement* gets: this is a structural parse
# refusal, a different category.
assert_num "bare else exit status" "$bare_else_status" -eq 1
assert_grep 'an else with neither if nor a block is refused' \
    -Fq "error[E2S18]" "$work/bare_else.stderr"

# #1840. All leaves are checked, including those skipped at run time. A
# failure on either side of a comparison must precede *every* later effect.
logic="$work/logic"
mkdir -p "$logic"
while read -r name condition; do
    cat >"$logic/$name.kofun" <<EOF
fn left() -> Text { return to_text(1 // 0) }
fn right() -> Text { write_text("rhs", "hit") return "0" }
fn main() -> Int {
    if $condition { write_text("then", "hit") } else { write_text("else", "hit") }
    return 0
}
EOF
done <<'CASES'
and_reached true && 1 // 0 == 0
or_reached false || 1 // 0 == 0
left_failed left() == right() || right() == "0"
right_failed "x" == left() && right() == ""
plain_failed left() == right()
CASES

while read -r name condition; do
    cat >"$logic/$name.kofun" <<EOF
fn main() -> Int {
    if $condition { print(1) }
    return 0
}
EOF
done <<'CASES'
wrong_left 0 && true
wrong_right true || 1
wrong_group (true || 1) && true
missing true ||
empty false || ()
unclosed (1 < 2 || true
mixed false && 1 < "x"
CASES
cat >"$logic/integer.kofun" <<'EOF'
fn number() -> Int { return 1 }
fn main() -> Int {
    if false && number() { print(1) }
    return 0
}
EOF
cat >"$logic/field.kofun" <<'EOF'
type Packet = { count: Int, enabled: Bool, }
fn test(p: Packet) -> Int {
    if false && p.count { return 1 }
    return 0
}
fn main() -> Int { return 0 }
EOF
sed 's/false && p.count/true || p.enabled < 1/' "$logic/field.kofun" >"$logic/mixed_field.kofun"
sed 's/false && p.count/true || -p.enabled == p.enabled/' "$logic/field.kofun" >"$logic/signed_field.kofun"
cat >"$logic/optional.kofun" <<'EOF'
fn observe(x: Int?) -> Int {
    if x != null || true { return x + 1 }
    return 0
}
fn main() -> Int { return 0 }
EOF
cat >"$logic/transfer.kofun" <<'EOF'
fn consume(take x: Bytes) -> Int { return stage2_bytes_len(x) }
fn main() -> Int {
    let x = stage2_bytes_empty()
    if true || 0 == consume(x) { print(1) }
    return 0
}
EOF
sed 's/consume(x)/consume((x))/' "$logic/transfer.kofun" >"$logic/grouped_transfer.kofun"
node "$root/tests/conformance/callable-purity/pair.mjs" "$COMPILER" \
    "$logic/pair" "$fixtures/logical.kofun" "$logic"/*.kofun

# Compare the source byte and the refusal category independently of parity.
while read -r name code byte; do
    rc=0
    "$COMPILER" --compile-outcome "$logic/$name.kofun" "$logic/$name.c" \
        "$logic/$name.ir" "$logic/$name.tokens" >"$logic/$name.out" || rc=$?
    assert_num "$name refusal" "$rc" -eq 1
    assert_grep "$name code" -F "error[$code]" "$logic/$name.out"
    location="at byte $byte"
    if test "$code" = E2S123; then
        # The ownership pass (#1830) can reject x before condition lowering.
        # Pin both its one-byte use and the declaration, never a later note.
        location="($location|at bytes $byte[.][.]$((byte + 1)); declared at bytes 91[.][.]92)"
    fi
    assert_grep "$name byte" -E "$location$" "$logic/$name.out"
    assert_absent "$name published C" "$logic/pair/c/$name.c"
done <<'CASES'
wrong_left E2S23 26
wrong_right E2S23 26
wrong_group E2S23 26
missing E2S23 26
empty E2S23 26
unclosed E2S23 26
mixed E2S15 37
integer E2S23 58
field E2S23 89
mixed_field E2S15 98
signed_field E2S15 88
optional E2S147 63
transfer E2S123 144
grouped_transfer E2S123 145
CASES

for opt in -O0 -O2; do
    for name in logical and_reached or_reached left_failed right_failed plain_failed; do
        run="$logic/$name.$opt"
        mkdir "$run"
        (
            cd "$run"
            if test "$opt" = -O0 && test -n "${NIX_HARDENING_ENABLE:-}"; then
                NIX_HARDENING_ENABLE=$(printf ' %s \n' "$NIX_HARDENING_ENABLE" |
                    sed 's/ fortify / /g; s/ fortify3 / /g')
                export NIX_HARDENING_ENABLE
            fi
            "$CC" -std=c11 "$opt" -Wall -Wextra -Werror -pedantic \
                "$logic/pair/c/$name.c" -o program
            rc=0
            timeout 10 ./program >out 2>err || rc=$?
            if test "$name" = logical; then
                assert_num "$opt logical exit" "$rc" -eq 0
                assert_file_empty "$opt logical stderr" err
                cmp "$fixtures/logical.stdout" out
            else
                assert_num "$opt $name exit" "$rc" -eq 1
                assert_file_empty "$opt $name stdout" out
                assert_grep "$opt $name trap" -F 'error[R010]' err
            fi
            for marker in rhs then else; do
                assert_absent "$opt $name wrote $marker" "$marker"
            done
        )
    done
done
echo 'PASS: grouped logical conditions check both sides and stop at the first failure'

printf '%s\n' \
    "PASS: else-if chains lower, and a later condition runs only when every earlier one was false"
