#!/usr/bin/env sh
# RFC-0002 stage 3 (#1195): the authority declaration in kofun.packages.toml is
# validated, rendered, and audit only. Removing it changes no compiler outcome.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
KOFUN="$ROOT/bin/kofun"
WORK=${KOFUN_AUTHORITY_AUDIT_TEST_WORK:-"$ROOT/build/authority-audit-metadata-test"}
ASSERT_CONTEXT='authority audit metadata'
. "$ROOT/tests/assertions/assert.sh"

rm -rf "$WORK"
mkdir -p "$WORK/project" "$WORK/cache"
cd "$WORK/project"
MANIFEST=kofun.packages.toml

printf 'alpha\n' >api.a
printf 'beta\n' >db.a
dependencies() {
    printf '%s\n' \
        '[dependency.api-dependency]' 'source = "file:api.a"' 'kind = "static-library"' \
        '[dependency.db-dependency]' 'source = "file:db.a"' 'kind = "static-library"'
}
attenuation() {
    printf '%s\n' '[[capability-attenuation]]' "dependency = \"$1\"" \
        'kind = "environment-read"' "keys = $2"
}
declaration() {
    printf '%s\n' '[capabilities]' 'environment-read = ["API_HOST", "DB_URL"]'
    attenuation api-dependency '["API_HOST"]'
    attenuation db-dependency '["DB_URL"]'
    printf '%s\n' '[trusted]' 'capability-bypasses = []'
}

cat >"$WORK/expected" <<'EOF'
Requested authority (audit declaration; not a grant)
  Environment read: API_HOST, DB_URL

Declared attenuation plan (audit declaration; not a grant)
  api-dependency: Environment read: API_HOST
  db-dependency: Environment read: DB_URL

Value-level enforcement
  Explicit EnvironmentAuthority parameter required

Trusted bypasses
  None declared
EOF

audit() {
    "$KOFUN" package audit >"$WORK/stdout" 2>"$WORK/stderr"
}

expect_view() {
    audit || assert_fail "$1: refused: $(cat "$WORK/stderr")"
    assert_eq "$1" "$(cat "$WORK/stdout")" "$(cat "$2")"
}

{ printf 'format = 1\n'; declaration; dependencies; } >"$MANIFEST"
expect_view 'RFC example' "$WORK/expected"

# Section and entry order do not reach the generated view.
{
    printf 'format = 1\n'
    dependencies
    printf '%s\n' '[trusted]' 'capability-bypasses = []'
    attenuation db-dependency '["DB_URL"]'
    attenuation api-dependency '[ "API_HOST" ]'
    printf '%s\n' '[capabilities]' 'environment-read = ["API_HOST","DB_URL"]'
} >"$MANIFEST"
expect_view 'reordered declaration' "$WORK/expected"

cat >"$WORK/none" <<'EOF'
Requested authority (audit declaration; not a grant)
  None declared

Declared attenuation plan (audit declaration; not a grant)
  None declared

Value-level enforcement
  Explicit EnvironmentAuthority parameter required

Trusted bypasses
  None declared
EOF
{ printf 'format = 1\n'; dependencies; } >"$MANIFEST"
expect_view 'omitted declaration' "$WORK/none"

{ printf 'format = 1\n'; printf '%s\n' '[trusted]' 'capability-bypasses = ["environment-read"]'; } >"$MANIFEST"
audit || assert_fail "declared bypass: refused: $(cat "$WORK/stderr")"
assert_grep 'declared bypass' \
    'Environment read: trusted native bypass; not enforced by Kofun authority values' "$WORK/stdout"

# Every refusal exits 2, names its reason and prints no partial declaration.
refuse() {
    label=$1
    reason=$2
    shift 2
    { printf 'format = 1\n'; dependencies; printf '%s\n' "$@"; } >"$MANIFEST"
    status=0
    audit || status=$?
    assert_num "$label status" "$status" -eq 2
    assert_empty "$label stdout" "$(cat "$WORK/stdout")"
    assert_grep "$label reason" -F "$reason" "$WORK/stderr"
}

keys() {
    printf 'environment-read = [%s]' "$1"
}
many=$(awk 'BEGIN { for (i = 0; i < 257; i++) printf "%s\"K%03d\"", (i ? "," : ""), i }')
most=$(awk 'BEGIN { for (i = 0; i < 256; i++) printf "%s\"K%03d\"", (i ? "," : ""), i }')
long=$(awk 'BEGIN { for (i = 0; i < 256; i++) printf "A" }')

{ printf 'format = 1\n[capabilities]\n'; keys "$most"; printf '\n'; } >"$MANIFEST"
audit || assert_fail "256 keys: refused: $(cat "$WORK/stderr")"

refuse 'duplicate key' 'DuplicateEnvironmentKey: A' '[capabilities]' "$(keys '"A", "A"')"
refuse 'unsorted keys' 'ascending byte order: A' '[capabilities]' "$(keys '"_B", "A"')"
refuse 'lowercase key' 'InvalidEnvironmentKey' '[capabilities]' "$(keys '"Path"')"
refuse 'empty key' 'InvalidEnvironmentKey' '[capabilities]' "$(keys '""')"
refuse 'leading digit' 'InvalidEnvironmentKey' '[capabilities]' "$(keys '"1A"')"
refuse '256-byte key' 'InvalidEnvironmentKey' '[capabilities]' "$(keys "\"$long\"")"
refuse '257 keys' 'EnvironmentAuthorityKeyLimitExceeded' '[capabilities]' "$(keys "$many")"
refuse 'not an array' 'one-line array' '[capabilities]' 'environment-read = "A"'
refuse 'trailing comma' 'one-line array' '[capabilities]' "$(keys '"A",')"
refuse 'missing comma' 'one-line array' '[capabilities]' "$(keys '"A" "B"')"
refuse 'second row' 'duplicate environment-read' '[capabilities]' "$(keys '"A"')" "$(keys '"B"')"
refuse 'second table' 'duplicate [capabilities]' '[capabilities]' '[capabilities]'
refuse 'unknown entry' 'unsupported manifest syntax' '[capabilities]' 'environment-write = []'
refuse 'unknown table' 'unsupported manifest syntax' '[grants]'
refuse 'entry outside table' 'unsupported manifest syntax' "$(keys '"A"')"
refuse 'unknown dependency' 'undeclared dependency: other' \
    '[capabilities]' "$(keys '"A"')" "$(attenuation other '["A"]')"
refuse 'widened keys' 'exceeds the application keys: B' \
    '[capabilities]' "$(keys '"A"')" "$(attenuation api-dependency '["B"]')"
refuse 'no application row' 'exceeds the application keys: A' "$(attenuation api-dependency '["A"]')"
refuse 'repeated pair' 'duplicate capability-attenuation for api-dependency' \
    '[capabilities]' "$(keys '"A"')" \
    "$(attenuation api-dependency '["A"]')" "$(attenuation api-dependency '[]')"
refuse 'missing keys' 'needs dependency, kind and keys' \
    '[[capability-attenuation]]' 'dependency = "api-dependency"' 'kind = "environment-read"'
refuse 'unknown kind' 'unknown capability kind: network' \
    '[[capability-attenuation]]' 'dependency = "api-dependency"' 'kind = "network"' 'keys = []'
refuse 'unknown bypass' 'unknown capability bypass: network' \
    '[trusted]' 'capability-bypasses = ["network"]'
refuse 'repeated bypass' 'duplicate capability bypass' \
    '[trusted]' 'capability-bypasses = ["environment-read", "environment-read"]'

# The declaration does not change what is resolved or locked.
export KOFUN_PACKAGE_CACHE="$WORK/cache"
{ printf 'format = 1\n'; dependencies; } >"$MANIFEST"
"$KOFUN" package lock >/dev/null
mv kofun.packages.lock "$WORK/lock-without"
{ printf 'format = 1\n'; declaration; dependencies; } >"$MANIFEST"
"$KOFUN" package lock >/dev/null
cmp "$WORK/lock-without" kofun.packages.lock ||
    assert_fail 'the declaration changed the lockfile'

# Deletion control: each program ends the same way with and without metadata.
# `takes` receives authority, `ambient` and `forged` try to obtain it from
# nothing, and `root` is a capability-taking program that does build.
printf '%s\n' \
    'fn read(read of a: EnvironmentAuthority, read key k: EnvironmentKey) -> Int {' \
    '    let v = Environment.get(a, k)' '    return 3' '}' \
    'fn main() -> Int { return 0 }' >takes.kofun
printf '%s\n' 'fn main() -> Int {' '    let v = Environment.get("API_HOST")' \
    '    return 0' '}' >ambient.kofun
printf '%s\n' 'fn forge() -> Int {' '    let a = EnvironmentAuthority()' '    return 0' '}' \
    'fn main() -> Int { return forge() }' >forged.kofun
printf '%s\n' 'fn main(take root: RootAuthority) -> Int {' '    return 0' '}' >root.kofun

outcomes() {
    for program in takes ambient forged; do
        status=0
        "$KOFUN" build "$program.kofun" -o "$program.bin" >"$program.log" 2>&1 || status=$?
        test ! -e "$program.bin" || assert_fail "$program produced an executable"
        printf '%s %s\n' "$program" "$status"
        cat "$program.log"
    done
    "$KOFUN" build root.kofun --target wasm32-wasi-command1 -o root.wasm >root.log 2>&1 ||
        assert_fail "root program: $(cat root.log)"
    printf 'root '
    "$KOFUN" digest root.wasm | awk '{ print $1 }'
}

rm -f "$MANIFEST" kofun.packages.lock
outcomes >"$WORK/without"
{ printf 'format = 1\n'; declaration; dependencies; } >"$MANIFEST"
outcomes >"$WORK/with"
assert_eq 'deletion control' "$(cat "$WORK/with")" "$(cat "$WORK/without")"
for line in 'takes 3' 'ambient 1' 'forged 1'; do
    assert_grep "deletion control $line" "$line" "$WORK/without"
done

printf '%s\n' 'authority audit metadata: validated, rendered, and audit only'
