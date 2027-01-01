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

# A CRLF manifest reads the same.
{ printf 'format = 1\n'; declaration; dependencies; } |
    awk '{ printf "%s\r\n", $0 }' >"$MANIFEST"
expect_view 'CRLF manifest' "$WORK/expected"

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
refuse 'vertical tab' 'one-line array' '[capabilities]' \
    "$(printf 'environment-read = ["A",\013"B"]')"
refuse 'form feed' 'one-line array' '[capabilities]' \
    "$(printf 'environment-read = ["A",\014"B"]')"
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

# Deletion control: the same dependencies and lock, with and without the
# declaration. The compiler's own authority corpus ends as it expects both ways,
# and a capability-taking program that builds gives the same bytes.
node "$ROOT/tests/authority_audit_cases.mjs" "$WORK/cases"
printf '%s\n' 'fn main(take root: RootAuthority) -> Int {' '    return 0' '}' >root.kofun
tab=$(printf '\t')

outcomes() {
    count=0
    while IFS=$tab read -r file code name; do
        status=0
        "$KOFUN" check "$file" >case.log 2>&1 || status=$?
        assert_grep "$1 $name" -F "error[$code]" case.log
        printf '%s %s\n' "$name" "$status"
        cat case.log
        count=$((count + 1))
    done <"$WORK/cases/list.tsv"
    assert_num "$1 corpus size" "$count" -ge 80
    rm -f root.wasm
    "$KOFUN" build root.kofun --target wasm32-wasi-command1 -o root.wasm >root.log 2>&1 ||
        assert_fail "$1 root program: $(cat root.log)"
    assert_file_nonempty "$1 root module" root.wasm
    mv root.wasm "$WORK/root-$1.wasm"
}

{ printf 'format = 1\n'; dependencies; } >"$MANIFEST"
"$KOFUN" package lock >/dev/null
outcomes without >"$WORK/without"
{ printf 'format = 1\n'; declaration; dependencies; } >"$MANIFEST"
outcomes with >"$WORK/with"
cmp "$WORK/without" "$WORK/with" || assert_fail 'the declaration changed a compiler outcome'
cmp "$WORK/root-without.wasm" "$WORK/root-with.wasm" ||
    assert_fail 'the declaration changed the built module'

printf '%s\n' 'authority audit metadata: validated, rendered, and audit only'
