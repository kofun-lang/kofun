#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
. "${KOFUN_SEMANTIC_PROTOCOL_LIB:-$ROOT/tests/fuzz/semantic_protocol.sh}"
ASSERT_CONTEXT='arithmetic model adapter'
. "$ROOT/tests/assertions/assert.sh"

action=${1-}
family=${2-}
identity=arithmetic-model

# Decode only the three forms emitted by arithmetic-lcg-v1. Check structure
# separately from the value: two different expressions may print the same Int.
matches_arithmetic_case() {
    case $left:$right:$factor:$shape in
        [1-9]:[1-9]:[1-4]:[012]) ;;
        *) return 1 ;;
    esac
    LC_ALL=C awk -v left="$left" -v right="$right" \
        -v factor="$factor" -v shape="$shape" '
        NR == 1 && $0 == "fn main() {" { next }
        NR == 2 && sub(/^    print\(/, "") && sub(/\)$/, "") {
            expr = $0
            if (expr ~ /^[1-9] \+ [1-9] \+ 20$/) kind = 0
            else if (expr ~ /^\([1-9] \+ [1-9]\) \* [1-4]$/) kind = 1
            else if (expr ~ /^[1-9] \* [1-9] \+ 10$/) kind = 2
            else exit 1

            gsub(/[()]/, "", expr)
            split(expr, terms, " ")
            if (kind != shape || terms[1] != left || terms[3] != right ||
                (kind == 1 && terms[5] != factor)) exit 1
            next
        }
        NR == 3 && $0 == "}" { next }
        { exit 1 }
        END { if (NR != 3) exit 1 }
    ' "$source"
}

case $action in
    capability)
        if test "$family" = arithmetic-int-core; then
            semantic_capability_write "$identity" oracle "$family" supported -
        else
            semantic_capability_write \
                "$identity" oracle "$family" unsupported family-unsupported
        fi
        ;;
    run)
        assert_num "argument count" "$#" -eq 6
        assert_eq "family" "$family" arithmetic-int-core
        source=$3
        case_meta=$4
        result=$5
        work=$6
        assert_regular_file "source" "$source"
        mkdir -p "$work"
        left=$(semantic_case_field "$case_meta" left)
        right=$(semantic_case_field "$case_meta" right)
        factor=$(semantic_case_field "$case_meta" factor)
        shape=$(semantic_case_field "$case_meta" shape)
        matches_arithmetic_case || exit 65
        case $shape in
            0) expected=$((left + right + 20)) ;;
            1) expected=$(((left + right) * factor)) ;;
            2) expected=$((left * right + 10)) ;;
            *) exit 2 ;;
        esac
        printf '%s\n' "$expected" >"$work/stdout"
        : >"$work/stderr"
        semantic_result_write \
            "$result" "$identity" oracle "$family" supported 0 \
            "$work/stdout" "$work/stderr" -
        ;;
    *) exit 2 ;;
esac
