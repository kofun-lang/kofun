#!/bin/sh
# Check the cause and fix texts and the page generated from them.
#   explain.sh          fail on a missing, unknown or stale entry
#   explain.sh write    regenerate docs/DIAGNOSTICS.md
set -eu

LC_ALL=C
export LC_ALL

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
REGISTRY=${KOFUN_DIAGNOSTIC_REGISTRY:-"$ROOT/tests/diagnostics/registry.tsv"}
SOURCE=${KOFUN_DIAGNOSTIC_EXPLANATIONS:-"$ROOT/tests/diagnostics/explanations.tsv"}
PAGE=${KOFUN_DIAGNOSTIC_PAGE:-"$ROOT/docs/DIAGNOSTICS.md"}
MODE=${1:-check}

fail() {
    printf '%s\n' "diagnostic explanations: $*" >&2
    exit 1
}

case $MODE in check | write) ;; *) fail "unknown mode: $MODE" ;; esac
test -f "$REGISTRY" || fail "missing registry: $REGISTRY"
test -f "$SOURCE" || fail "missing source: $SOURCE"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/kofun-diagnostic-explain.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM

awk -F '\t' '
    FNR == 1 { file++ }
    /^#/ || NF == 0 { next }
    file == 1 {
        registered[$1] = 1
        # The families whose codes must all be explained.
        if ($2 ~ /^stage2-/) required[$1] = 1
        next
    }
    function refuse(text) {
        printf "diagnostic explanations: %s\n", text > "/dev/stderr"
        failed = 1
    }
    NF != 3 { refuse("row " FNR " has " NF " fields; expected 3"); next }
    $1 == "" || $2 == "" || $3 == "" { refuse("empty field at row " FNR); next }
    !($1 in registered) { refuse("unregistered code: " $1) }
    previous != "" && $1 <= previous { refuse("unsorted or duplicate code: " $1) }
    { previous = $1; explained[$1] = 1 }
    END {
        for (code in required)
            if (!(code in explained)) refuse("no entry for " code)
        exit failed
    }
' "$REGISTRY" "$SOURCE" || exit 1

{
    printf '%s\n' \
        '# Diagnostic codes' \
        '' \
        'Why a compiler diagnostic was raised and what to change. `at byte N` in a' \
        'message is a UTF-8 byte offset into the source. This page covers the' \
        '`stage2-*` families of `tests/diagnostics/registry.tsv`.' \
        '' \
        'Generated from `tests/diagnostics/explanations.tsv` by' \
        '`sh tests/diagnostics/explain.sh write`; edit that file, not this one.'
    awk -F '\t' '
        /^#/ || NF == 0 { next }
        { printf "\n## %s\n\n%s\n\n**Fix:** %s\n", $1, $2, $3 }
    ' "$SOURCE"
} >"$WORK/page.md"

if test "$MODE" = write; then
    cp "$WORK/page.md" "$PAGE"
else
    cmp -s "$WORK/page.md" "$PAGE" ||
        fail "stale page: $PAGE; run sh tests/diagnostics/explain.sh write"
fi
printf '%s\n' "PASS: diagnostic explanations cover every stage2-* code"
