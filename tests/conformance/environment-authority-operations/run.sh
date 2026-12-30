#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cases="$root/tests/conformance/environment-authority-operations"
work=$(mktemp -d "${TMPDIR:-/tmp}/kofun-environment-operations.XXXXXX")
trap 'rm -rf "$work"' EXIT HUP INT TERM
ASSERT_CONTEXT='environment authority operations'
. "$root/tests/assertions/assert.sh"

for level in 0 2; do
    "${CC:-cc}" -std=c11 -Wall -Wextra -Werror -pedantic "-O$level" \
        -I"$root/bootstrap/stage2" "$cases/driver.c" -o "$work/driver-O$level"
done
node "$cases/check.mjs" "$work" "$@"

# The CLI preserves diagnostics and does not run any partial program.
fixtures="e350_missing_authority e351_outside_grant"
if test "${1-}" = --compiler; then
    fixtures="$fixtures e356_pure_environment_read"
fi
for name in $fixtures; do
    src="$root/tests/diagnostics/stage2/$name"
    printf 'saved executable\n' >"$work/program"
    printf 'saved C\n' >"$work/program.c"
    for command in check build run; do
        set -- "$command" "$src.kofun"
        if test "$command" = build; then
            set -- "$@" -o "$work/program" --emit-c "$work/program.c"
        fi
        rc=0
        "$root/bin/kofun" "$@" >"$work/observed" 2>&1 || rc=$?
        test "$rc" -eq 1 || fail "$name $command exited $rc"
        cmp "$src.stderr" "$work/observed" || fail "$name $command changed the diagnostic"
        printf 'saved executable\n' | cmp - "$work/program" || fail "executable overwritten"
        printf 'saved C\n' | cmp - "$work/program.c" || fail "C overwritten"
    done
done
echo 'PASS: check, build and run preserve environment diagnostics and both destinations'
