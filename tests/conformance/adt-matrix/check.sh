#!/bin/sh
# #1288, first slice. capabilities.tsv has a row for every (backend, corpus)
# pair, but its reason column is prose. This holds the three ADT match corpora's
# rows to what they say:
#
#   supported    each rejection case is refused with its own diagnostic, so a
#                generic parse error cannot stand in for the language rule;
#   unsupported  the backend really refuses. A scalar control compiles, and the
#                same program plus one `type` declaration does not.
#
# The non-C backends refuse at the declaration and do not yet name ADT or match.
# Naming them is a later slice of #1288.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
CORPORA='adt adt-exhaustiveness enum-match-value'
MANIFEST=${KOFUN_ADT_MATRIX_MANIFEST:-"$ROOT/tests/conformance/capabilities.tsv"}
ASSERT_CONTEXT='adt matrix'
. "$ROOT/tests/assertions/assert.sh"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/kofun-adt-matrix.XXXXXX")
trap 'rm -rf "$WORK"' 0 1 2 15

# compile BACKEND SOURCE DIR: the adapter's own compile step. 125 from the
# availability check means the executor is missing; compiling still works.
compile() {
    mkdir -p "$3"
    (
        KOFUN_ROOT=$ROOT
        export KOFUN_ROOT
        . "$ROOT/tests/conformance/backends/$1.sh"
        if command -v backend_check_available >/dev/null 2>&1; then
            available=0
            backend_check_available >/dev/null 2>&1 || available=$?
            test "$available" -eq 0 || test "$available" -eq 125 || exit 99
        fi
        backend_compile "$2" "$3/program" "$3"
    ) >"$3/out" 2>&1
}

# The declaration goes first: the native backends refuse anything after `main`,
# which would say nothing about `type`. The control has a helper function so
# both programs take the native backends' general function path.
printf '%s\n' 'fn one(x: Int) -> Int {' '    return x' '}' '' 'fn main() {' \
    '    print(one(1))' '}' >"$WORK/control.kofun"
{
    printf '%s\n' 'type Reply =' '    | Pending' '    | Ready(value: Int)' ''
    cat "$WORK/control.kofun"
} >"$WORK/declared.kofun"

# The stable text each backend gives for the declaration. Stage 1 reports byte 0
# for this refusal, so for it only the control separates the construct.
refusal() {
    case $1 in
        c11-stage1) printf 'error[EA103] at line 1, column 1 (byte 0): invalid Stage 1 Core type or scope' ;;
        native-x86_64 | native-aarch64) printf 'unsupported function Core at byte 0: expected top-level native Core function' ;;
        wasm32-node) printf 'line 1: wasm32 Core supports only top-level `fn` declarations' ;;
        *) assert_fail "no pinned refusal for backend $1" ;;
    esac
}

rows=0
for corpus in $CORPORA; do
    for adapter in "$ROOT"/tests/conformance/backends/*.sh; do
        backend=$(basename "${adapter%.sh}")
        state=$(awk -F '\t' -v b="$backend" -v c="$corpus" '$1 == b && $2 == c { print $3 }' "$MANIFEST")
        assert_nonempty "row for $backend / $corpus" "$state"
        rows=$((rows + 1))
        test "$state" = unsupported || continue
        if test ! -d "$WORK/$backend"; then
            compile "$backend" "$WORK/control.kofun" "$WORK/$backend/control" ||
                assert_fail "$backend control did not compile: $(cat "$WORK/$backend/control/out")"
            status=0
            compile "$backend" "$WORK/declared.kofun" "$WORK/$backend/declared" || status=$?
            assert_ne "$backend accepted a type declaration" "$status" 0
            assert_grep "$backend refusal" -F "$(refusal "$backend")" "$WORK/$backend/declared/out"
        fi
        # Every runnable case of the corpus is refused too, with no artifact.
        for source in "$ROOT/tests/conformance/$corpus"/*.kofun; do
            case $source in */expectations.kofun) continue ;; esac
            grep -q '^# expect-stdout: ' "$source" || continue
            work="$WORK/$backend/$corpus-$(basename "${source%.kofun}")"
            status=0
            compile "$backend" "$source" "$work" || status=$?
            assert_ne "$backend compiled $corpus/$(basename "$source")" "$status" 0
            test ! -e "$work/program" ||
                assert_fail "$backend refused $corpus/$(basename "$source") but left an artifact"
        done
    done
done
assert_num 'matrix rows' "$rows" -eq 15

# The rejection cases, held to their own diagnostics on the supporting backend.
while read -r case code; do
    status=0
    compile c11-stage2 "$ROOT/tests/conformance/$case.kofun" "$WORK/stage2/$case" || status=$?
    assert_ne "c11-stage2 accepted $case" "$status" 0
    assert_grep "$case diagnostic" -F "error[$code]" "$WORK/stage2/$case/out"
done <<'EOF'
adt/unknown_constructor E2S16
adt-exhaustiveness/missing_constructor E2S25
adt-exhaustiveness/redundant_catch_all E2S26
enum-match-value/join_mismatch E2S30
EOF

printf '%s\n' 'adt matrix: 15 rows held to executed results'
