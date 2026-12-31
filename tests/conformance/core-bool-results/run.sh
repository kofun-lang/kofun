#!/bin/sh
# #1834. Verify both compilers and exercise the C they agree on.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
CASES="$ROOT/tests/conformance/core-bool-results"
LOCALS="$ROOT/tests/stage2/bool-locals"
LIST="$ROOT/tests/stage2/list-int-signatures"
ASSERT_CONTEXT='Core Bool results'
. "$ROOT/tests/assertions/assert.sh"
. "$ROOT/bootstrap/stage2/build.sh"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/kofun-bool-results.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
CC=${CC:-cc}
kofun_stage2_build "$ROOT" "$WORK/stage2"

# #1946. Compare the expression diagnostics, including the primary span
# from the same authority adapter used for Int argument diagnostics.
# Use the embedded O0 observer as the CLI seed too.
"$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$ROOT/tests/conformance/call-arguments/observer_test.c" -o "$WORK/observer"
node "$ROOT/tests/conformance/core-bool-results/int-results/check.mjs" \
    "$WORK/int-results" "$WORK/observer" "$WORK/observer" "$WORK/stage2"

# The compiler's own lowering path has to fit the same scope budget as any
# other source. Extract just these two functions to catch drift quickly.
sed -n '/^fn lower_body(/,/^}/p; /^fn lower_bool_match(/,/^}/p' \
    "$ROOT/bootstrap/stage2/compiler.kofun" >"$WORK/lowering.kofun"
"$WORK/stage2" --emit-scope-hir "$WORK/lowering.kofun" "$WORK/lowering.hir"
assert_num 'both lowering functions passed scope analysis' \
    "$(grep -c '^hir-function|' "$WORK/lowering.hir")" -eq 2

# Exercise the actual helper that stopped the full-source probe, without
# compiling the entire compiler or depending on the generated range tables.
sed -n '/^fn unicode_hex_value(/,/^}/p; /^fn unicode_in_ranges(/,/^}/p' \
    "$ROOT/bootstrap/stage2/compiler.kofun" >"$WORK/ranges.kofun"
cat >>"$WORK/ranges.kofun" <<'KOFUN'
fn main() -> Int {
    let ranges = "00004100005A00006100007A"
    if unicode_in_ranges(65, ranges) { print(1) } else { print(2) }
    if unicode_in_ranges(91, ranges) { print(3) } else { print(4) }
    if unicode_in_ranges(122, ranges) { print(5) } else { print(6) }
    return 0
}
KOFUN
printf '1\n4\n5\n' >"$WORK/ranges.stdout"
# #1847. Exercise the real ASCII fast path. The encoder that follows it
# uses mutable Text and is outside this gate.
sed -n '/^fn unicode_scalar_width(/,/^}/p; /^fn c_identifier_name(/,/^    if ascii { return identifier }/p' \
    "$ROOT/bootstrap/stage2/compiler.kofun" >"$WORK/ascii.kofun"
cat >>"$WORK/ascii.kofun" <<'KOFUN'
    return "escaped"
}

fn main() -> Int {
    print(c_identifier_name("abc"))
    print(c_identifier_name("a古墳"))
    print(c_identifier_name("古b"))
    return 0
}
KOFUN
printf 'abc\nescaped\nescaped\n' >"$WORK/ascii.stdout"
set -- "$CASES"/*.kofun "$LOCALS"/*.kofun "$LIST/direct_bool_result.kofun" \
    "$WORK/ranges.kofun" "$WORK/ascii.kofun"
matches="$ROOT/tests/conformance/syntax/issues_35_47"
node "$ROOT/tests/conformance/callable-purity/pair.mjs" \
    "$WORK/stage2" "$WORK/pair" "$@" "$LOCALS"/logic/*.kofun "$matches/match_bool.kofun" \
    "$matches/match_guard.kofun" "$matches/match_guard_error.kofun" \
    "$matches/match_guard_non_exhaustive.kofun" "$matches/match_duplicate_true.kofun"

# Scope construction precedes lowering. Even a negated term outside the
# executable grammar must not change a comparison's type or hide an outer
# name before the final operand has read it.
for scoped in "$LOCALS/local_scope.kofun" "$LOCALS"/logic/*.kofun
do
    name=$(basename "$scoped" .kofun)
    grep -E '^(binding|use)\|' "$WORK/pair/c/$name.scope-hir" >"$WORK/bindings"
    cmp "${scoped%.kofun}.bindings" "$WORK/bindings"
done
# With short-circuit lowering (#1845) the same binding check is executable.
if test -f "$WORK/pair/c/local_logic.c"; then
    set -- "$@" "$LOCALS/logic/local_logic.kofun"
fi

# The pair check compares the C bytes, including absence on failure. Give
# each case an independent oracle so two identical mistakes fail as well.
for source
do
    stem=$(basename "$source" .kofun)
    c="$WORK/pair/c/$stem.c"
    case $stem in
        minimal|predicates|direct_bool_result|failure|ranges|chain|builtins|same_name)
            assert_grep "$stem declares a Bool result" -Fq 'static bool kofun_fn_' "$c"
            ;;
        local_values|local_scope|local_failure|local_logic|ascii)
            assert_grep "$stem declares a Bool binding" -Fq 'bool k_b' "$c"
            ;;
        *)
            rc=0
            "$WORK/stage2" --compile-outcome "$source" "$WORK/$stem.c" \
                "$WORK/$stem.ir" "$WORK/$stem.tokens" \
                >"$WORK/$stem.out" 2>"$WORK/$stem.err" || rc=$?
            assert_num "$stem status" "$rc" -eq 1
            assert_file_empty "$stem stderr" "$WORK/$stem.err"
            cmp "${source%.kofun}.stdout" "$WORK/$stem.out"
            assert_absent "$stem refused C" "$WORK/$stem.c"
            assert_absent "$stem C seed output" "$c"
            assert_absent "$stem Kofun output" "$WORK/pair/kofun/$stem.c"
            continue
            ;;
    esac

    for opt in -O0 -O2
    do
        (
            # The Nix compiler wrapper enables glibc fortification even
            # at -O0, where glibc requires that it be turned off.
            if test "$opt" = -O0 && test -n "${NIX_HARDENING_ENABLE:-}"; then
                NIX_HARDENING_ENABLE=$(printf ' %s \n' "$NIX_HARDENING_ENABLE" |
                    sed 's/ fortify / /g; s/ fortify3 / /g')
                export NIX_HARDENING_ENABLE
            fi
            "$CC" -std=c11 "$opt" -I"$ROOT/unicode" -Wall -Wextra -Werror -pedantic "$c" -o "$WORK/program"
        )
        rc=0
        (cd "$WORK" && ./program) >"$WORK/out" 2>"$WORK/err" || rc=$?
        if test "$stem" = failure || test "$stem" = local_failure; then
            # print() checks kofun_failed itself and would hide an entry
            # into the wrong branch. A file records the entry directly.
            assert_num "$stem $opt status" "$rc" -eq 1
            assert_absent "$stem $opt entered a branch" "$WORK/entered"
            assert_file_empty "$stem $opt stdout" "$WORK/out"
            cmp "$CASES/failure.stderr" "$WORK/err"
        else
            assert_num "$stem $opt status" "$rc" -eq 0
            assert_file_empty "$stem $opt stderr" "$WORK/err"
            case $stem in
                minimal) assert_file_empty "$stem $opt stdout" "$WORK/out" ;;
                *) cmp "${source%.kofun}.stdout" "$WORK/out" ;;
            esac
        fi
    done
done
echo 'PASS: Core Bool results and locals, binding identity, branch selection, checked failure and typed refusals'
