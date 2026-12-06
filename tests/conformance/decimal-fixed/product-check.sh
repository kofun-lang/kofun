#!/usr/bin/env sh
# The focused gate of the registered `decimal-fixed` product corpus.
#
# The shared runner (tests/conformance/run.sh) proves what C11 Stage 2 can
# execute. This gate proves the other three things the capability matrix and
# the published claim depend on:
#
#   1. the four `unsupported` rows are falsifiable. A row flipped to
#      `supported` in scratch data must make the shared runner fail, because
#      the adapter behind that row cannot execute the corpus. Without this, a
#      row edit would publish support that nothing observed.
#   2. the corpus observes one typed resource refusal, and the refusal leaves
#      no artifact behind.
#   3. the documentation states the shipped profile, the shipped corpus, and
#      the one backend that executes it, and the const-generic scaffold is not
#      presented as the product.
#   4. the release claim and the published public row are one row joined to
#      one claim, with the bounded wording the matrix actually supports.
set -eu

ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../.." && pwd)
CORPUS="$ROOT/tests/conformance/decimal-fixed"
MANIFEST="$ROOT/tests/conformance/capabilities.tsv"
BACKENDS="$ROOT/tests/conformance/backends"
RUNNER="$ROOT/tests/conformance/run.sh"
CLAIMS="$ROOT/release/claims.json"
PUBLIC="$ROOT/docs/MVP_IMPLEMENTED.md"
FIXED_PROFILE='kofun.fixed-decimal/v1'
CLAIM_ID='fixed-decimal-v1'
WORDING='Decimal-backed Fixed[S] values with static scale'

fail() {
    printf '%s\n' "FAIL: decimal-fixed: $1" >&2
    exit 1
}

WORK=$(mktemp -d "${TMPDIR:-/tmp}/kofun-decimal-fixed-product.XXXXXX")
trap 'rm -rf "$WORK"' 0 1 2 15

test -f "$MANIFEST" || fail "the conformance capability manifest is missing"
test -d "$BACKENDS" || fail "the conformance backend directory is missing"

# --- 1. the four unsupported rows are falsifiable --------------------------

for backend in c11-stage1 native-aarch64 native-x86_64 wasm32-node; do
    mkdir -p "$WORK/$backend/backends"
    cp "$BACKENDS/$backend.sh" "$WORK/$backend/backends/"
    {
        head -1 "$MANIFEST"
        awk -F '	' -v backend="$backend" '
            BEGIN { OFS = "\t" }
            NR > 1 && $1 == backend {
                if ($2 == "decimal-fixed") {
                    print $1, $2, "supported", "tests/conformance/run.sh", "-"
                } else {
                    print
                }
            }
        ' "$MANIFEST"
    } >"$WORK/$backend/manifest.tsv"

    set +e
    KOFUN_CONFORMANCE_BACKENDS="$WORK/$backend/backends" \
    KOFUN_CONFORMANCE_CAPABILITIES="$WORK/$backend/manifest.tsv" \
        sh "$RUNNER" "$CORPUS" >"$WORK/$backend.out" 2>&1
    status=$?
    set -e

    test "$status" -ne 0 ||
        fail "the $backend backend executed the corpus after its row was flipped to supported"
    grep -qF "FAIL [$backend]" "$WORK/$backend.out" ||
        fail "the $backend mutation did not report a corpus failure"
    printf '%s\n' \
        "PASS: the $backend row cannot be flipped to supported"
done

# --- 2. the typed resource refusal leaves no partial result ----------------

set +e
"$ROOT/bin/kofun" build "$CORPUS/reject_digit_limit.kofun" \
    -o "$WORK/digit-limit" >"$WORK/digit-limit.out" 2>"$WORK/digit-limit.err"
status=$?
set -e
test "$status" -ne 0 ||
    fail "the D001 digit-limit case compiled"
grep -qF 'error[D001]: Decimal significand exceeds the profile' \
    "$WORK/digit-limit.out" "$WORK/digit-limit.err" ||
    fail "the D001 digit-limit case did not report the typed D001 diagnostic"
test ! -e "$WORK/digit-limit" ||
    fail "the D001 digit-limit case left an artifact behind"
printf '%s\n' \
    "PASS: the D001 resource refusal is typed and leaves no partial result"

# --- 3. the documentation states the shipped truth --------------------------

for doc in docs/DECIMAL.md docs/TYPE_SYSTEM.md stdlib/decimal/README.md \
    tests/conformance/const-generics/README.md
do
    grep -qF "$FIXED_PROFILE" "$ROOT/$doc" ||
        fail "$doc does not name the shipped Fixed profile $FIXED_PROFILE"
done
for doc in docs/DECIMAL.md docs/TYPE_SYSTEM.md stdlib/decimal/README.md
do
    grep -qF 'tests/conformance/decimal-fixed/' "$ROOT/$doc" ||
        fail "$doc does not name the registered decimal-fixed product corpus"
    grep -qF 'task decimal-fixed' "$ROOT/$doc" ||
        fail "$doc does not name the registered decimal-fixed gate"
done

# The const-generic scaffold is not the product: the only `type Fixed` in that
# corpus is the negative reserved-name refusal, and its exact diagnostic is
# still pinned by the corpus that owns it.
fixed_declarations=$(grep -rlE '^[[:space:]]*type[[:space:]]+Fixed[[:space:]]*=' \
    "$ROOT/tests/conformance/const-generics" 2>/dev/null | LC_ALL=C sort || true)
test "$fixed_declarations" = \
    "$ROOT/tests/conformance/const-generics/product/shadow_fixed.kofun" ||
    fail "the const-generics corpus declares a Fixed record outside the reserved-name refusal: $fixed_declarations"
grep -qF 'error[E2S32]: nominal record cannot shadow built-in type `Fixed`' \
    "$ROOT/tests/conformance/const-generics/product/shadow_fixed.stdout" ||
    fail "the reserved-name refusal lost its exact diagnostic"
printf '%s\n' \
    "PASS: the documentation states $FIXED_PROFILE and the const-generic scaffold is not the product"

# --- 4. the release claim and the public row are one join ------------------

if ! node - "$CLAIMS" "$PUBLIC" "$CLAIM_ID" "$WORDING" "$FIXED_PROFILE" \
    >"$WORK/join.out" 2>"$WORK/join.err" <<'NODE'

const fs = require('fs')
const [claimsPath, publicPath, claimId, wording, profile] = process.argv.slice(2)
const manifest = JSON.parse(fs.readFileSync(claimsPath, 'utf8'))
const claims = manifest.claims.filter((claim) => claim.id === claimId)
if (claims.length !== 1) {
    console.error(`expected exactly one ${claimId} claim, found ${claims.length}`)
    process.exit(1)
}
const claim = claims[0]
const problems = []
if (claim.state !== 'checkpoint') problems.push(`state is ${claim.state}`)
if (claim.public_wording !== wording) problems.push('public_wording drifted')
if (claim.public_status.length === 0) problems.push('public_status is empty')
if (claim.targets.join(',') !== 'c11,stage2') {
    problems.push(`targets are ${claim.targets.join(',')}`)
}
if (claim.positive_gate?.command !== 'task decimal-fixed') {
    problems.push('the positive gate is not task decimal-fixed')
}
if (claim.reproduction?.command !== 'task decimal-fixed') {
    problems.push('the reproduction command is not task decimal-fixed')
}
if (claim.negative_boundary?.evidence !== 'tests/conformance/capabilities.tsv') {
    problems.push('the negative boundary is not the conformance capability matrix')
}
for (const needed of [
    '0..6144',
    'rounding',
    'back-conversion',
    'same-scale',
    'scale-additive',
    'c11-stage1',
    'native-aarch64',
    'native-x86_64',
    'wasm32-node',
]) {
    if (!claim.public_status.includes(needed)) {
        problems.push(`public_status does not name ${needed}`)
    }
}
if (!claim.bounded_capability.includes(profile)) {
    problems.push(`bounded_capability does not name ${profile}`)
}

const rows = fs.readFileSync(publicPath, 'utf8').split('\n')
const published = rows
    .filter((line) => line.startsWith('|'))
    .map((line) => line.slice(1, -1).split(' | ').map((cell) => cell.trim()))
    .filter((cells) => cells[0] === wording)
if (published.length !== 1) {
    problems.push(`the public source publishes ${published.length} rows for this wording`)
} else {
    const cells = published[0]
    if (cells[1] !== claim.public_status) {
        problems.push('the published status differs from the claim public_status')
    }
    if (cells[3] !== `\`${claimId}\``) {
        problems.push(`the published Claim cell is ${cells[3]}`)
    }
}
if (problems.length !== 0) {
    for (const problem of problems) console.error(`release join: ${problem}`)
    process.exit(1)
}
NODE
then
    cat "$WORK/join.err" >&2
    fail "the fixed-decimal-v1 claim and its public row do not join"
fi

printf '%s\n' \
    "PASS: the $CLAIM_ID claim joins exactly one published row with the bounded wording"

printf '%s\n' \
    "PASS: the decimal-fixed product gate, its false-support mutations, its documentation truth, and its release join"
