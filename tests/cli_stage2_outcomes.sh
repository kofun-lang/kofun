#!/usr/bin/env sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
KOFUN="$ROOT/bin/kofun"
SUITE="$ROOT/tests/diagnostics/stage2"
WORK=${KOFUN_CLI_OUTCOME_WORK:-"$ROOT/build/cli-stage2-outcomes"}
TASK_TMP="$WORK/tmp"
STAGE1_BUILD="$WORK/stage1"
STAGE2_BUILD="$WORK/stage2"

fail() {
    printf '%s\n' "FAIL: $*" >&2
    exit 1
}

rm -rf "$WORK"
mkdir -p "$TASK_TMP" "$STAGE1_BUILD" "$STAGE2_BUILD"

run_kofun() {
    TMPDIR="$TASK_TMP" \
    KOFUN_BUILD_DIR="$STAGE1_BUILD" \
    KOFUN_STAGE2_BUILD_DIR="$STAGE2_BUILD" \
        "$KOFUN" "$@"
}

expect_cli_failure() {
    source=$1
    expected_status=$2
    golden=$3
    stem=$(basename "${source%.kofun}")
    stdout="$WORK/$stem.check.stdout"
    stderr="$WORK/$stem.check.stderr"

    set +e
    run_kofun check "$source" >"$stdout" 2>"$stderr"
    status=$?
    set -e
    test "$status" -eq "$expected_status" ||
        fail "$stem check exited $status instead of $expected_status"
    test ! -s "$stdout" || fail "$stem check wrote stdout"
    cmp "$golden" "$stderr" ||
        fail "$stem check did not preserve the Stage 2 diagnostic"
}

checked=0
for source in "$SUITE"/*.kofun; do
    stem=$(basename "${source%.kofun}")
    mode=$(sed -n 's/^# diagnostic-mode: //p' "$source")
    code=$(sed -n 's/^# expect-code: //p' "$source")
    case "$mode:$code" in
        ownership:E2S20)
            # E2S20 means the optional ownership checker does not apply. The
            # ordinary compiler still validates this source successfully.
            run_kofun check "$source" >"$WORK/$stem.check.stdout" \
                2>"$WORK/$stem.check.stderr" ||
                fail "$stem general check should remain valid"
            test ! -s "$WORK/$stem.check.stderr" ||
                fail "$stem general check wrote stderr"
            ;;
        compile:E2S10)
            expect_cli_failure "$source" 3 "$SUITE/$stem.stderr"
            ;;
        compile:*|ownership:E007|ownership:E2S21)
            expect_cli_failure "$source" 1 "$SUITE/$stem.stderr"
            ;;
        scoped-ownership:E2S18[3-8])
            # `kofun check` reports the scoped ownership class (#1163)
            # rather than whichever unimplemented construct compiled first.
            expect_cli_failure "$source" 1 "$SUITE/$stem.stderr"
            ;;
        *)
            fail "unhandled Stage 2 diagnostic mode/code: $mode/$code"
            ;;
    esac
    checked=$((checked + 1))
done

# A semantic refusal must reach every public command before C compilation.
# In particular, #1869 used to report an undeclared C identifier from run.
expect_no_output() {
    stem=$1
    source="$SUITE/$stem.kofun"
    for command in emit-c build run; do
        case "$command" in
            emit-c) set -- emit-c "$source" "$WORK/$stem.c" ;;
            build)  set -- build "$source" -o "$WORK/$stem" ;;
            run)    set -- run "$source" ;;
        esac
        stdout="$WORK/$stem.$command.stdout"
        stderr="$WORK/$stem.$command.stderr"
        status=0
        run_kofun "$@" >"$stdout" 2>"$stderr" || status=$?
        test "$status" -eq 1 ||
            fail "$stem $command exited $status instead of 1"
        test ! -s "$stdout" || fail "$stem $command wrote stdout"
        cmp "$SUITE/$stem.stderr" "$stderr" ||
            fail "$stem $command did not preserve the Stage 2 diagnostic"
        test ! -e "$WORK/$stem.c" || fail "$stem $command committed C"
        test ! -e "$WORK/$stem" || fail "$stem $command committed an executable"
        test ! -e "$STAGE1_BUILD/$stem.c" || fail "$stem $command committed intermediate C"
    done
}

expect_no_output e2s35_self_reference
expect_no_output e2s35_print_value

# A declaration after the use makes the very same argument a function
# value. apply(1, print) must invoke it, exit zero and print nothing.
declared="$WORK/declared_print.kofun"
sed '/^#/d' "$SUITE/e2s35_print_value.kofun" >"$declared"
printf '\nfn print(x: Int) -> Int { return x - 1 }\n' >>"$declared"
run_kofun run "$declared" >"$WORK/declared.stdout" 2>"$WORK/declared.stderr" ||
    fail 'the declared print function was not passed as a value'
test ! -s "$WORK/declared.stdout" && test ! -s "$WORK/declared.stderr" ||
    fail 'passing the declared print function produced output'

compiler="$STAGE2_BUILD/kofun-stage2"
test -x "$compiler" || fail 'public checks did not build the Stage 2 compiler'
check_outcome() {
    name=$1
    expected=$2
    source=$3
    set +e
    "$compiler" --compile-outcome "$source" \
        "$WORK/$name.c" "$WORK/$name.ir" "$WORK/$name.tokens" \
        >"$WORK/$name.outcome.stdout" 2>"$WORK/$name.outcome.stderr"
    status=$?
    set -e
    test "$status" -eq "$expected" ||
        fail "$name outcome was $status instead of $expected"
    test ! -s "$WORK/$name.outcome.stderr" ||
        fail "$name outcome wrote internal stderr"
}

check_outcome valid 0 "$ROOT/bootstrap/fixtures/answer.kofun"
check_outcome invalid 1 "$SUITE/e2s35_self_reference.kofun"
check_outcome unsupported 3 "$SUITE/e2s10_unsupported_statement.kofun"
check_outcome ownership 3 \
    "$ROOT/bootstrap/stage2/fixtures/borrowed_copy_int.kofun"
test -s "$WORK/valid.c" || fail 'valid outcome omitted C output'
for name in invalid unsupported ownership; do
    test ! -e "$WORK/$name.c" ||
        fail "$name outcome committed C output"
done

fake_stage2="$WORK/fake-stage2"
mkdir -p "$fake_stage2"
cp "$ROOT/tests/fixtures/stage2_unsupported_compiler.sh" \
    "$fake_stage2/kofun-stage2"
chmod +x "$fake_stage2/kofun-stage2"
touch "$fake_stage2/kofun-stage2"
TMPDIR="$TASK_TMP" \
KOFUN_BUILD_DIR="$WORK/fallback-stage1" \
KOFUN_STAGE2_BUILD_DIR="$fake_stage2" \
    "$KOFUN" emit-c "$ROOT/bootstrap/fixtures/answer.kofun" \
    "$WORK/fallback.c" >"$WORK/fallback.stdout" 2>"$WORK/fallback.stderr"
test ! -s "$WORK/fallback.stderr" ||
    fail 'explicit Stage 1 compatibility fallback wrote stderr'
grep -F 'Generated by the Kofun-written Stage 1 seed compiler' \
    "$WORK/fallback.c" >/dev/null ||
    fail 'status 3 did not use the explicit Stage 1 compatibility path'

# #1897. A compiler is published by rename, so a compile that fails after
# writing its output leaves nothing where the next command would execute it.
broken_cc="$WORK/broken-cc"
cat >"$broken_cc" <<'BROKEN_CC'
#!/bin/sh
: >"$(dirname -- "$0")/broken-cc.ran"
while test "$#" -gt 1; do
    if test "$1" = -o; then
        printf 'partial' >"$2"
        chmod +x "$2"
    fi
    shift
done
exit 1
BROKEN_CC
chmod +x "$broken_cc"
set +e
TMPDIR="$TASK_TMP" \
CC="$broken_cc" \
KOFUN_BUILD_DIR="$WORK/interrupted-stage1" \
KOFUN_STAGE2_BUILD_DIR="$fake_stage2" \
    "$KOFUN" emit-c "$ROOT/bootstrap/fixtures/answer.kofun" \
    "$WORK/interrupted.c" >"$WORK/interrupted.stdout" 2>"$WORK/interrupted.stderr"
interrupted_status=$?
set -e
test "$interrupted_status" -ne 0 ||
    fail 'a failed Stage 1 compile was reported as success'
test -z "$(ls -A "$WORK/interrupted-stage1")" ||
    fail 'a failed compile left a file where Stage 1 is published'
# `check` and `test` translate with `set -e` off, so there a failed build has to
# be passed on by hand: nothing partial is published, and a binary left from an
# earlier build is neither replaced nor run. Stage 1 is already built.
mkdir -p "$WORK/interrupted-module/app" "$WORK/interrupted-resolver"
printf '%s\n' 'module app.main' 'fn main() -> Int {' '    return 0' '}' \
    >"$WORK/interrupted-module/app/main.kofun"
resolver="$WORK/interrupted-resolver/kofun-module-resolver"
run_on_module() {
    TMPDIR="$TASK_TMP" \
    KOFUN_BUILD_DIR="$STAGE1_BUILD" \
    KOFUN_STAGE2_BUILD_DIR="$STAGE2_BUILD" \
    KOFUN_MODULE_RESOLVER_BUILD_DIR="$WORK/interrupted-resolver" \
        "$KOFUN" "$1" "$WORK/interrupted-module/app/main.kofun" \
        >"$WORK/interrupted-$1.stdout" 2>"$WORK/interrupted-$1.stderr"
}
expect_build_failure() {
    rm -f "$WORK/broken-cc.ran"
    set +e
    CC="$broken_cc" run_on_module "$1"
    module_status=$?
    set -e
    test -e "$WORK/broken-cc.ran" ||
        fail "\`kofun $1\` did not try to build the module resolver"
    test "$module_status" -ne 0 ||
        fail "\`kofun $1\` succeeded although the module resolver did not build"
}
for command_name in check test; do
    expect_build_failure "$command_name"
    test -z "$(ls -A "$WORK/interrupted-resolver")" ||
        fail "a failed compile under \`kofun $command_name\` published a resolver"
done
run_on_module check || fail 'the module fixture does not pass `kofun check`'
touch -t 200001010000 "$resolver"
cp "$resolver" "$WORK/resolver.before"
for command_name in check test; do
    expect_build_failure "$command_name"
    cmp -s "$resolver" "$WORK/resolver.before" ||
        fail "a failed refresh under \`kofun $command_name\` changed the old resolver"
    test "$(ls -A "$WORK/interrupted-resolver")" = kofun-module-resolver ||
        fail "a failed refresh under \`kofun $command_name\` left files behind"
done
# The other compilers `bin/kofun` builds are held to the same rule by shape.
if grep -nE -- '-o "\$[A-Z0-9_]*(COMPILER|RESOLVER)"' "$KOFUN"; then
    fail 'bin/kofun writes a published compiler path directly'
fi

printf '%s\n' \
    "PASS: public CLI covered $checked Stage 2 diagnostic fixtures by mode" \
    'PASS: check/emit-c/build/run preserve semantic diagnostics and artifacts' \
    'PASS: Stage 2 outcomes distinguish invalid from unsupported lowering' \
    'PASS: explicit Stage 1 compatibility fallback remains executable' \
    'PASS: compilers are published by rename; an interrupted build leaves nothing to execute'
