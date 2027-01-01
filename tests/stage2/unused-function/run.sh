#!/bin/sh
set -eu

# #1358. A function the program never calls.
#
# The whole defect was that `check` accepted the program and `cc` rejected it,
# so the assertion that matters is the **strict build** rather than the output:
# a golden alone would have passed on any host whose `cc` did not implement
# `-Wunused-function`, and would have kept passing if the fix regressed on a
# host that does.
#
# The flags below are the ones `bin/kofun` uses for emitted C, `-Werror`
# included, because the point is that the toolchain's own build succeeds.

root=$(CDPATH= cd -- "$(dirname "$0")/../../.." && pwd)
fixtures="$root/tests/stage2/unused-function"
work=${TMPDIR:-/tmp}/kofun-stage2-unused-function.$$
trap 'rm -rf "$work"' EXIT HUP INT TERM
mkdir -p "$work"
ASSERT_CONTEXT='stage2 unused function'
. "$root/tests/assertions/assert.sh"

if command -v cc >/dev/null 2>&1; then
    compiler=cc
elif command -v clang >/dev/null 2>&1; then
    compiler=clang
elif command -v gcc >/dev/null 2>&1; then
    compiler=gcc
else
    echo "unused-function: a C11 compiler is required" >&2
    exit 1
fi

. "$root/bootstrap/stage2/build.sh"
kofun_stage2_build "$root" "$work/kofun-stage2"

builds() {
    stem=$1
    "$work/kofun-stage2" "$fixtures/$stem.kofun" \
        "$work/$stem.c" "$work/$stem.ir" "$work/$stem.tokens" \
        >"$work/$stem.compile" 2>"$work/$stem.compile.stderr" ||
        assert_fail "$stem did not compile: $(cat "$work/$stem.compile.stderr")"
    "$compiler" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
        -I "$root/unicode" "$work/$stem.c" -o "$work/$stem.bin" ||
        assert_fail "$stem emitted C that a strict C11 compiler rejects"
    "$work/$stem.bin" >"$work/$stem.stdout"
    cmp "$fixtures/$stem.stdout" "$work/$stem.stdout" ||
        assert_fail "$stem differs from its golden"
}

builds uncalled
builds all_called
builds unused_parameter

# #1972. A local that is only stored to, or only declared. C reports the first
# as set-but-unused, so a store must not count as a use. Each right-hand side
# prints, and the golden pins one evaluation each in source order.
builds assigned_only
"$compiler" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    -I "$root/unicode" "$work/assigned_only.c" -o "$work/assigned_only.O0" ||
    assert_fail 'assigned_only does not build at -O0'
"$work/assigned_only.O0" >"$work/assigned_only.O0.stdout"
cmp "$fixtures/assigned_only.stdout" "$work/assigned_only.O0.stdout" ||
    assert_fail 'assigned_only differs from its golden at -O0'
node "$fixtures/hosted.mjs" "$fixtures/assigned_only.kofun" \
    "$work/hosted.c" "$work/hosted.ir" "$work/hosted.tokens" ||
    assert_fail 'compiler.kofun did not compile assigned_only'
cmp "$work/assigned_only.c" "$work/hosted.c" ||
    assert_fail 'the two compiler sources emit different C for assigned_only'

# The stored value is never read, and its evaluation still happens: a
# right-hand side that traps stops the program where it did before.
"$work/kofun-stage2" "$fixtures/assigned_trap.kofun" \
    "$work/assigned_trap.c" "$work/assigned_trap.ir" "$work/assigned_trap.tokens" \
    >"$work/assigned_trap.compile" ||
    assert_fail 'assigned_trap did not compile'
"$compiler" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
    -I "$root/unicode" "$work/assigned_trap.c" -o "$work/assigned_trap.bin" ||
    assert_fail 'assigned_trap emitted C that a strict C11 compiler rejects'
status=0
"$work/assigned_trap.bin" >"$work/assigned_trap.stdout" \
    2>"$work/assigned_trap.stderr" || status=$?
assert_num 'assigned_trap exit status' "$status" -eq 1
assert_grep 'assigned_trap reports the division' \
    -Fq -- 'division by zero' "$work/assigned_trap.stderr"
printf '1\n' | cmp - "$work/assigned_trap.stdout" ||
    assert_fail 'assigned_trap printed past its trap'

# #1978. Clang diagnoses unreferenced static inline helpers in the main
# translation unit. Compare both emitters before trying each available host.
printf '%s\n' 'fn main() { print(0) }' >"$work/minimal.kofun"
printf '0\n' >"$work/minimal.expected"
cat >"$work/helpers.kofun" <<'KOFUN'
fn main() {
    let items = [7, 8]
    print(items[0])
    print(len(items))
    if is_digit("1") && is_space(" ") { print(1) }
    if starts_with("abc", "a") && contains("abc", "b") { print(2) }
    print(find("abc", "b"))
    print(stage2_unicode_scalar_at("abc", 0))
    print(text_slice("abc", 1, 2))
    print("x" + to_text(4))
}
KOFUN
printf '7\n2\n1\n2\n1\n97\nb\nx4\n' >"$work/helpers.expected"
for program in minimal helpers; do
    "$work/kofun-stage2" "$work/$program.kofun" "$work/$program.c" \
        "$work/$program.ir" "$work/$program.tokens" >"$work/$program.compile"
    node "$fixtures/hosted.mjs" "$work/$program.kofun" \
        "$work/hosted.c" "$work/hosted.ir" "$work/hosted.tokens"
    cmp "$work/$program.c" "$work/hosted.c" ||
        assert_fail "runtime helper references differ for $program"
    for host in gcc clang; do
        command -v "$host" >/dev/null 2>&1 || continue
        for opt in -O0 -O2; do
            "$host" -std=c11 "$opt" -Wall -Wextra -Werror -pedantic \
                -I "$root/unicode" "$work/$program.c" -o "$work/$program.bin"
            "$work/$program.bin" >"$work/$program.stdout"
            cmp "$work/$program.expected" "$work/$program.stdout" ||
                assert_fail "$program output differs with $host $opt"
        done
    done
done

# #1720. A `let`-bound lambda nobody calls. The reference is emitted per lifted
# lambda, so the fixture binds two uncalled ones: a fix that referenced only
# the first would leave the second unbuildable. The symbol is read out of the
# emitted C rather than hard-coded, because a fixture that pins `kofun_lambda_1`
# starts testing the HIR binding numbering instead of the rule.
builds uncalled_lambda
builds called_lambda
for stem in uncalled_lambda called_lambda; do
    assert_grep "$stem lifts a lambda" \
        -Fq -- 'static int64_t kofun_lambda_' "$work/$stem.c"
done
lambda_refs=$(
    grep -oE '\(void\)kofun_lambda_[0-9]+;' "$work/uncalled_lambda.c" |
        sort -u | grep -c . || true
)
test "$lambda_refs" -ge 2 ||
    assert_fail "uncalled_lambda references fewer than two lifted lambdas (saw $lambda_refs)"

# The mechanism, not just the outcome. Each non-`main` function gets its own
# reference, so a fix that emitted one line for the first function would leave
# the second unbuildable on a host that reports the warning -- and this gate
# would otherwise agree with it.
for name in unused_first unused_second used k_u005408_u008A08; do
    assert_grep "the emitted C references $name" \
        -Fq -- "(void)kofun_fn_$name;" "$work/uncalled.c"
done

# The non-ASCII name is referenced by its escaped spelling and never by its
# raw one. That is the defect this fixture exists for: the first version of
# this fix wrote the raw name, and only `tests/unicode` caught it.
assert_not_grep 'no reference uses the raw non-ASCII identifier' \
    -Fq -- '(void)kofun_fn_合計;' "$work/uncalled.c"

# #1548. The same defect one level down: a parameter the body does not use.
# `check` accepted the program and `cc` rejected the emitted C with
# `-Werror=unused-parameter`, naming a `k_bN` the author never wrote.
#
# The strict build above is the assertion that matters, for the reason at the
# head of this file — a golden alone passes on a host that does not implement
# the warning. These pin the mechanism, so a fix that emitted one discard and
# stopped, or that walked the parameter list from the wrong end, is caught on a
# host that does not report it either.
#
# The discarded ids are read out of the emitted signature rather than written
# here, because a fixture that hard-codes `k_b1` starts testing the binding
# numbering instead of the rule.
for fn_name in first middle last none_used; do
    signature=$(
        grep -m1 "^static int64_t kofun_fn_$fn_name(" \
            "$work/unused_parameter.c" || true
    )
    test -n "$signature" ||
        assert_fail "unused_parameter emitted no signature for $fn_name"
    body=$(
        awk "/^static int64_t kofun_fn_$fn_name\\(.*\\) \\{\$/,/^\\}\$/" \
            "$work/unused_parameter.c"
    )
    discards=$(printf '%s\n' "$body" | grep -c '(void)k_b' || true)
    case $fn_name in
        none_used) want=2 ;;
        middle) want=1 ;;
        *) want=1 ;;
    esac
    test "$discards" -eq "$want" ||
        assert_fail "$fn_name discards $discards parameter(s), expected $want"
done

# A parameter the body *does* use must not be discarded. Without this the rule
# could be "discard every parameter", which compiles just as well and says
# nothing — and it would hide a later change that stopped detecting use at all.
#
# Stated as the property rather than as a pattern: the id that was discarded
# appears nowhere else in the body it was discarded in. An earlier version of
# this assertion looked for a literal `+` and failed, because the emitter
# lowers addition through `kofun_add` — which is exactly the kind of
# coincidence a pattern-matching assertion mistakes for the rule.
middle_body=$(
    awk '/^static int64_t kofun_fn_middle\(.*\) \{$/,/^\}$/' \
        "$work/unused_parameter.c"
)
discarded=$(
    printf '%s\n' "$middle_body" |
        sed -n 's/^ *(void)\(k_b[0-9]*\);$/\1/p'
)
test -n "$discarded" ||
    assert_fail 'middle discarded no parameter'
others=$(
    printf '%s\n' "$middle_body" |
        grep -v '(void)' |
        grep -c "\b$discarded\b" || true
)
test "$others" -eq 1 ||
    assert_fail "middle discarded $discarded, which its body uses $((others - 1)) time(s)"

# `main` is not referenced: it is the entry point, never `static`, and a
# `(void)kofun_fn_main;` would name a symbol that does not exist.
assert_not_grep 'the emitted C does not reference main as a function symbol' \
    -Fq -- '(void)kofun_fn_main;' "$work/uncalled.c"

# The references sit with the runtime helpers' own, which is where this
# emitter already solved the same problem for itself. A fix that invented a
# second mechanism somewhere else would pass everything above.
assert_grep 'the references sit in the same prologue as the runtime helpers' \
    -Fq -- '(void)kofun_bit_wrapping_add;' "$work/uncalled.c"

# #1628. These fixtures used to be checked only through non-executing gates.
# Exercise strict emission and runtime, then restore each defective emitted
# shape and require the host compiler to reject it for the original reason.
for source in \
    tests/conformance/inference/hm-levels/recursion.kofun \
    tests/conformance/syntax/issues_48_60/token-spans.kofun \
    tests/typed-sidecar/fixtures/stage2_events.kofun
do
    stem=$(basename "$source" .kofun)
    "$root/bin/kofun" build "$root/$source" --emit-c "$work/$stem.c" \
        -o "$work/$stem.bin" || assert_fail "$stem did not build through the CLI"
    "$compiler" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
        "$work/$stem.c" -o "$work/$stem.strict" ||
        assert_fail "$stem emitted invalid strict C11"
    "$work/$stem.strict" >"$work/$stem.stdout" ||
        assert_fail "$stem did not execute"
    case $stem in
        recursion)
            assert_file_empty 'discarding a recursive lambda does not call it' \
                "$work/$stem.stdout"
            sed 's/(void)kofun_lambda_\([0-9]*\);/(void)k_b\1;/' \
                "$work/$stem.c" >"$work/$stem.mutant.c"
            needle=undeclared ;;
        token-spans)
            assert_eq 'unused scalar preserves surrounding output' \
                "$(cat "$work/$stem.stdout")" 'a"b'
            sed '/(void)k_b[0-9]*;/d' "$work/$stem.c" >"$work/$stem.mutant.c"
            needle=unused ;;
        stage2_events)
            assert_eq 'unused enum preserves surrounding output' \
                "$(cat "$work/$stem.stdout")" 42
            sed '/(void)k_b[0-9]*;/d' "$work/$stem.c" >"$work/$stem.mutant.c"
            needle=unused ;;
    esac
    if "$compiler" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
        "$work/$stem.mutant.c" -o "$work/$stem.mutant" \
        >"$work/$stem.mutant.stdout" 2>"$work/$stem.mutant.stderr"; then
        assert_fail "$stem reintroduced emission defect compiled"
    fi
    assert_grep "$stem mutation names its emission defect" \
        -q "$needle" "$work/$stem.mutant.stderr"
done

# Discarding the binding must not discard its initializer's effects or traps.
printf '%s\n' \
    'fn effect() -> Int {' '    print(7)' '    return 9' '}' \
    'fn main() {' '    let unused = effect()' '    print(99)' '}' >"$work/effect.kofun"
"$root/bin/kofun" build "$work/effect.kofun" -o "$work/effect.bin" ||
    assert_fail 'the unused effectful initializer did not build'
"$work/effect.bin" >"$work/effect.stdout" || assert_fail 'the effect fixture failed'
printf '7\n99\n' >"$work/effect.expected"
cmp "$work/effect.expected" "$work/effect.stdout" ||
    assert_fail 'discarding a binding changed its initializer effects'
printf '%s\n' 'fn main() {' '    let unused = 1 // 0' '    print(99)' '}' >"$work/trap.kofun"
"$root/bin/kofun" build "$work/trap.kofun" -o "$work/trap.bin" ||
    assert_fail 'the unused trapping initializer did not build'
if "$work/trap.bin" >"$work/trap.stdout" 2>"$work/trap.stderr"; then
    assert_fail 'discarding a binding erased its initializer trap'
fi
assert_file_empty 'a trapped initializer stops subsequent output' "$work/trap.stdout"
assert_grep 'the initializer keeps its runtime diagnostic' -q 'error\[R' "$work/trap.stderr"

printf '%s\n' \
    'PASS: all three #1628 fixtures build and execute; reintroducing each emitted defect fails by name; initializer effects and traps are preserved' \
    'PASS: an uncalled function builds under the strict flags the toolchain uses, each non-main function is referenced once in the runtime prologue, and calling every function still builds' \
    'PASS: a parameter the body does not use is discarded in first, middle, last and every position, and a parameter that is used is not'
