#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
HERE="$ROOT/tests/conformance/trait-dictionary-stage2"
WORK=$1
ASSERT_CONTEXT=trait-dictionary-stage2
. "$ROOT/tests/assertions/assert.sh"
export KOFUN_ROOT="$ROOT" KOFUN_CONFORMANCE_STAGE1_WORK="$WORK/stage1"
MANIFEST=${KOFUN_CONFORMANCE_CAPABILITIES:-"$ROOT/tests/conformance/capabilities.tsv"}
sh "$ROOT/tests/conformance/run.sh" "$HERE"

# Run the supported CLI as well. Its normal driver also owns fallback to
# Stage 1 and must not treat a dictionary call as an unsupported program.
"$ROOT/bin/kofun" check "$HERE/choose.kofun"
status=0
"$ROOT/bin/kofun" run "$HERE/choose.kofun" || status=$?
assert_eq "choose via kofun run" "$status" 37

for adapter in "$ROOT"/tests/conformance/backends/*.sh; do
    backend=$(basename "$adapter" .sh)
    state=$(awk -F '\t' -v b="$backend" '$1 == b && $2 == "trait-dictionary-stage2" {print $3}' "$MANIFEST")
    if test "$backend" = c11-stage2; then
        assert_eq "$backend capability" "$state" supported
        continue
    fi
    assert_eq "$backend capability" "$state" unsupported
    (
        . "$adapter"
        # A cross executor is optional for a compile-time refusal. Failure
        # to build the compiler itself must still fail this gate.
        if command -v backend_check_available >/dev/null 2>&1; then
            backend_check_available || assert_eq "$backend unavailable executor" "$?" 125
        fi
        for name in choose ordered_slots; do
            dir="$WORK/$backend-$name"
            mkdir "$dir"
            status=0
            backend_compile "$HERE/$name.kofun" "$dir/program" "$dir" >"$dir/log" 2>&1 || status=$?
            case $backend in
                c11-stage1) test "$status" = 125 && grep -q '^error\[EA103\]' "$dir/log" ;;
                native-*) test "$status" = 1 && grep -q 'unsupported function Core' "$dir/log" ;;
                wasm32-node) test "$status" = 1 && grep -q 'wasm32 Core supports only top-level' "$dir/log" ;;
                *) false ;;
            esac || {
                cat "$dir/log" >&2
                echo "FAIL: $backend did not refuse $name as declared (exit $status)" >&2
                exit 1
            }
            for file in "$dir"/program*; do
                assert_absent "$backend $name refused output" "$file"
            done
        done
        echo "PASS: $backend refused both dictionary programs before execution"
    )
done
