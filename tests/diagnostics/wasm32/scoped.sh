#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
SUITE="$ROOT/tests/diagnostics/wasm32"
ASSERT_CONTEXT='wasm32 scoped parallelism'
. "$ROOT/tests/assertions/assert.sh"

# The diagnostic dispatcher and the runtime gate can run concurrently.
WORK=$(mktemp -d "${TMPDIR:-/tmp}/kofun-wasm32-scoped.XXXXXX")
trap 'rm -rf "$WORK"' 0 1 2 15
export KOFUN_WASM_BUILD_DIR="$WORK/compiler"

refuse() {
    status=0
    "$ROOT/bin/kofun" build "$1" --target wasm32 -o "$WORK/out.wasm" \
        >"$WORK/stdout" 2>"$WORK/stderr" || status=$?
    assert_num "$1 status" "$status" -eq 1
    assert_file_empty "$1 stdout" "$WORK/stdout"
    cmp "$2" "$WORK/stderr" || assert_fail "$1 diagnostic changed"
    if test -f "$WORK/original"; then
        cmp "$WORK/original" "$WORK/out.wasm" || assert_fail "$1 replaced existing output"
    else
        assert_absent "$1 output" "$WORK/out.wasm"
    fi
    set -- "$WORK"/out.wasm.tmp.*
    assert_absent "temporary module" "$1"
}

refuse "$SUITE/scoped.kofun" "$SUITE/scoped.stderr"
printf 'previous output\n' >"$WORK/original"
cp "$WORK/original" "$WORK/out.wasm"
refuse "$SUITE/scoped.kofun" "$SUITE/scoped.stderr"
rm "$WORK/original" "$WORK/out.wasm"

# Test each spelling as the first unsupported construct. The whole scope
# fixture above stops at par before either method can be reached.
check_form() {
    printf 'fn main() {\n    %b\n}\n' "$1" >"$WORK/form.kofun"
    printf 'kofun wasm32: error[EWASM001] at line %s (bytes %s): target wasm32 does not support scoped parallelism `%s`\n' \
        "$2" "$3" "$4" >"$WORK/expected"
    refuse "$WORK/form.kofun" "$WORK/expected"
}
check_form 'par # leading bar\n        |s| { }' 2 16..19 par
check_form 'scope.spawn(fn() => 1)' 2 22..27 spawn
check_form 'scope. # comment\n        spawn (fn() => 1)' 3 41..46 spawn
check_form 'task.join()' 2 21..25 join

# Names are contextual. Comments and unqualified calls remain ordinary Core.
cat >"$WORK/names.kofun" <<'EOF'
# par |s| { s.spawn(fn() => 1).join() }
fn spawn(join: Int) -> Int { return join }
fn main() {
    let par = 42
    print(spawn(par))
}
EOF
"$ROOT/bin/kofun" build "$WORK/names.kofun" --target wasm32 -o "$WORK/names.wasm" >/dev/null
assert_file_nonempty "ordinary names" "$WORK/names.wasm"

for expression in 'par |> spawn()' 's.spawner()' 'h.joined()' 'h.join'; do
    printf 'fn main() {\n    %s\n}\n' "$expression" >"$WORK/other.kofun"
    case $expression in
        *'|>'*) message='a pipeline is specified by call-arguments v1 but not recognized by wasm32 Core' ;;
        *) message='unsupported token in wasm32 arithmetic Core' ;;
    esac
    printf 'kofun wasm32: line 2: %s\n' "$message" >"$WORK/expected"
    refuse "$WORK/other.kofun" "$WORK/expected"
done

assert_grep 'target decision' -Fx \
    '| `wasm32` | `par`, `.spawn(…)`, `.join()` | unsupported | `EWASM001` |' \
    "$ROOT/spec/concurrency/scoped-parallelism-v1.md"
printf '%s\n' 'PASS: wasm32 refuses scoped parallelism at its source span without publishing a module'
