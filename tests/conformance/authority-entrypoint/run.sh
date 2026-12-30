#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cases="$root/tests/conformance/authority-entrypoint"
work=$(mktemp -d "${TMPDIR:-/tmp}/kofun-authority-entrypoint.XXXXXX")
trap 'rm -rf "$work"' EXIT HUP INT TERM
ASSERT_CONTEXT='authority entrypoint'
. "$root/tests/assertions/assert.sh"

# The #1244 probe drives compile_file and the private API used for sidecars.
for level in 0 2; do
    "${CC:-cc}" -std=c11 -Wall -Wextra -Werror -pedantic "-O$level" \
        -I"$root/bootstrap/stage2" "$root/tests/conformance/authority-affine-state/flow-driver.c" \
        -o "$work/driver-O$level"
done
node "$cases/check.mjs" "$work"

# No user code may run while the carrier is unavailable. Exercise refusal
# with absent and existing destinations through the public command.
printf '%s\n' 'fn main(take root: RootAuthority) -> Int { print(999) return 0 }' >"$work/root.kofun"
printf '%s\n' 'error[E2S10]: unsupported Core parameter type RootAuthority at byte 19' >"$work/expected"
refuse() {
    rc=0
    "$root/bin/kofun" "$@" >"$work/output" 2>&1 || rc=$?
    test "$rc" -eq 3 || fail "$1 exited $rc instead of 3"
    cmp "$work/expected" "$work/output" || fail "$1 changed the pre-ABI refusal"
}
refuse check "$work/root.kofun"
refuse build "$work/root.kofun" -o "$work/root" --emit-c "$work/root.c"
test ! -e "$work/root" && test ! -e "$work/root.c" || fail "a failed build published an artifact"
printf '%s\n' "saved executable" >"$work/root"
printf '%s\n' "saved C" >"$work/root.c"
refuse build "$work/root.kofun" -o "$work/root" --emit-c "$work/root.c"
refuse run "$work/root.kofun"
printf '%s\n' "saved executable" | cmp - "$work/root" || fail "executable overwritten"
printf '%s\n' "saved C" | cmp - "$work/root.c" || fail "C overwritten"
printf '%s\n' 'PASS: root-aware check, build and run retain E2S10 and preserve existing destinations'
