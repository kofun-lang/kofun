#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
ASSERT_CONTEXT='Stage 2 build reuse'
. "$ROOT/tests/assertions/assert.sh"

ordinary_consumers='tests/conformance/adt-exhaustiveness/run.sh
tests/conformance/aggregate-bridge/run.sh
tests/conformance/call-arguments/run.sh
tests/conformance/const-generics/run.sh
tests/conformance/discovery/run.sh
tests/conformance/syntax/issues_48_60/run.sh
tests/conformance/backends/c11-stage2.sh
spec/roadmap-31-34/verify-current-gates.sh'

printf '%s\n' "$ordinary_consumers" |
while IFS= read -r consumer; do
    assert_grep "$consumer sources the shared builder" \
        -Fq 'bootstrap/stage2/build.sh' "$ROOT/$consumer"
    assert_grep "$consumer calls the shared builder" \
        -Fq 'kofun_stage2_build ' "$ROOT/$consumer"
done

for consumer in \
    tests/conformance/adt-exhaustiveness/run.sh \
    tests/conformance/aggregate-bridge/run.sh \
    tests/conformance/call-arguments/run.sh \
    tests/conformance/syntax/issues_48_60/run.sh \
    tests/conformance/backends/c11-stage2.sh \
    spec/roadmap-31-34/verify-current-gates.sh
do
    assert_not_grep "$consumer has no direct ordinary Stage 2 compile" \
        -Fq 'bootstrap/stage2/compiler.c' "$ROOT/$consumer"
done

# These two gates still need one deliberately distinct compiler build. The
# marker makes that exception reviewable and prevents the ordinary arm from
# being copied back beside it.
assert_num "discovery specialized Stage 2 source references" \
    "$(grep -c 'bootstrap/stage2/compiler.c' \
        "$ROOT/tests/conformance/discovery/run.sh")" -eq 1
assert_grep "discovery names the macro-variant exception" \
    -Fq 'stage2-build-reuse: specialized macro-variant build' \
    "$ROOT/tests/conformance/discovery/run.sh"

# Const-generics retains the source reference used by its falsification: it
# writes a deliberately collapsed compiler pair and proves the product gate
# catches it. The ordinary executable now comes only from the helper.
assert_not_grep "const-generics removed its ordinary compile output" \
    -Fq '"$ROOT/bootstrap/stage2/compiler.c" -o "$WORK/kofun-stage2"' \
    "$ROOT/tests/conformance/const-generics/run.sh"
assert_grep "const-generics retains the collapsed-pair mutation" \
    -Fq '"$ROOT/bootstrap/stage2/compiler.c" >"$WORK/collapsed.c"' \
    "$ROOT/tests/conformance/const-generics/run.sh"

assert_grep "shared ordinary build retains optimized strict warnings" \
    -Fq -- '-std=c11 -O2 -Wall -Wextra -Werror -pedantic' \
    "$ROOT/bootstrap/stage2/build.sh"

verify_body=$(sed -n '/^  verify:/,$p' "$ROOT/Taskfile.yml")
for redundant in selfhost-frontend selfhost-c11 selfhost-c11-control; do
    if printf '%s\n' "$verify_body" |
        grep -Eq "^[[:space:]]+$redundant[[:space:]]*\\\\$"
    then
        assert_fail "$redundant repeats the shared profile scan in verify"
    fi
done
assert_grep "default profile checks frontend completion" \
    -Fq 'test -z "$phase" || test "$phase" = frontend' \
    "$ROOT/bootstrap/selfhost/check-profile.sh"
assert_grep "default profile checks c11-text completion" \
    -Fq 'test -z "$phase" || test "$phase" = c11-text' \
    "$ROOT/bootstrap/selfhost/check-profile.sh"
assert_grep "default profile checks c11-control completion" \
    -Fq 'test -z "$phase" || test "$phase" = c11-control' \
    "$ROOT/bootstrap/selfhost/check-profile.sh"

# #1899. check captures emit_c's status with errexit off, and test calls it
# in a conditional. Neither may execute a cached compiler after refresh fails.
(
    work=$(mktemp -d)
    trap 'rm -rf "$work"' 0
    unset KOFUN_STAGE2_COMPILER
    export KOFUN_BUILD_DIR="$work" KOFUN_STAGE2_BUILD_DIR="$work" CC="$work/fail-cc"
    # test ensures Stage 1 first. Keep its build out of the failure probe.
    printf '%s\n' '#!/bin/sh' 'exit 17' >"$work/kofun-stage1"
    cat >"$CC" <<'FAIL_CC'
#!/bin/sh
while test "$#" -gt 1; do
    if test "$1" = -o; then
        printf 'partial' >"$2"
        : >"$0.called"
        exit 17
    fi
    shift
done
exit 2
FAIL_CC
    printf '%s\n' '#!/bin/sh' ': >"$0.ran"' 'exit 17' >"$work/kofun-stage2"
    chmod +x "$work/kofun-stage1" "$work/kofun-stage2" "$CC"
    touch -t 200001010000 "$work/kofun-stage2"
    cp "$work/kofun-stage2" "$work/before"
    printf '%s\n' '# include in a comment triggers the token probe' 'fn main() {}' \
        >"$work/probe.kofun"
    for command in check test; do
        for source in "$ROOT/bootstrap/fixtures/answer.kofun" "$work/probe.kofun"; do
            label="$command ${source##*/}"
            rm -f "$CC.called"
            if "$ROOT/bin/kofun" "$command" "$source" >"$work/out" 2>"$work/err"; then
                assert_fail "$label succeeded despite the failed Stage 2 build"
            fi
            assert_present "$label tried to refresh Stage 2" "$CC.called"
            assert_absent "$label ran a stale compiler" "$work/kofun-stage2.ran"
            cmp -s "$work/before" "$work/kofun-stage2" ||
                assert_fail "$label replaced the last complete compiler"
        done
    done

    # A supplied replacement must still be usable without calling CC.
    rm -f "$CC.called"
    printf '%s\n' '#!/bin/sh' 'test "$1" = --compile-outcome || exit 2' \
        'echo "int main(void) { return 0; }" >"$3"' >"$work/replacement"
    chmod +x "$work/replacement"
    KOFUN_STAGE2_COMPILER="$work/replacement" \
        "$ROOT/bin/kofun" check "$ROOT/bootstrap/fixtures/answer.kofun" >/dev/null ||
        assert_fail 'check rejected a supplied replacement compiler'
    assert_absent 'supplied replacement rebuilt from source' "$CC.called"
    cmp -s "$work/replacement" "$work/kofun-stage2" ||
        assert_fail 'check did not publish the supplied replacement'
)

printf '%s\n' \
    'PASS: failed Stage 2 refresh never runs the stale compiler' \
    'PASS: eight ordinary Stage 2 consumers reuse the shared compiler' \
    'PASS: specialized compiler builds remain explicit and independent' \
    'PASS: aggregate verify scans the self-host profile once'
