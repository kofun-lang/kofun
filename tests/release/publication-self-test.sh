#!/bin/sh
# Prove `release/verify-publication.sh` fails closed (#1685).
#
# The command is the eighty-line publication block from `docs/RELEASING.md`,
# moved out so it can be run against fixtures. Moving a check out of the
# document must not move it out of the proof, so this drives the command with a
# scratch git remote, a `gh` stand-in and a digest stand-in, and asserts that
# each way a broken publication can look is refused: a draft, a non-prerelease,
# a short asset list, a missing asset, an incomplete or repeated manifest
# entry, a digest mismatch, and a release commit that disagrees with `HEAD`.
set -eu

ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../.." && pwd)

TMP_PARENT="$ROOT/build/tmp"
mkdir -p "$TMP_PARENT"
WORK=$(mktemp -d "$TMP_PARENT/release-publication-self-test.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM

repo="$WORK/repo"
mkdir -p "$repo/release" "$repo/bin" "$WORK/bin"
cp "$ROOT/release/verify-publication.sh" "$ROOT/release/fail-closed.sh" "$repo/release/"
printf '0.0.1-seed\n' >"$repo/VERSION"
printf 'payload\n' >"$repo/payload.txt"

git -C "$repo" init -q -b main
git -C "$repo" config user.email self-test@example.invalid
git -C "$repo" config user.name 'release self-test'
git -C "$repo" add -A
git -C "$repo" commit -q -m base
git -C "$repo" tag v0.0.1-seed
sha=$(git -C "$repo" rev-parse HEAD)

git init -q --bare "$WORK/remote.git"
git -C "$repo" remote add release-target "$WORK/remote.git"
git -C "$repo" push -q release-target main
git -C "$repo" push -q release-target v0.0.1-seed

# A `gh` stand-in for the two subcommands the script uses.
cat >"$WORK/bin/gh" <<'SHIM'
#!/bin/sh
command=$1
sub=$2
case "$command $sub" in
    'release view')
        json=; jqexpr=
        shift 2
        while test "$#" -gt 0; do
            case "$1" in
                --json) json=$2; shift 2 ;;
                --jq) jqexpr=$2; shift 2 ;;
                *) shift ;;
            esac
        done
        case "$jqexpr" in
            .isDraft) cat "${GH_FIXTURE:?}/is_draft" ;;
            .isPrerelease) cat "${GH_FIXTURE:?}/is_prerelease" ;;
            '.assets | length') cat "${GH_FIXTURE:?}/asset_count" ;;
            *) printf 'fake gh: unknown --jq %s\n' "$jqexpr" >&2; exit 2 ;;
        esac
        ;;
    'release download')
        dir=
        shift 2
        while test "$#" -gt 0; do
            case "$1" in
                --dir) dir=$2; shift 2 ;;
                *) shift ;;
            esac
        done
        cp "${GH_FIXTURE:?}"/assets/* "$dir/" || exit 1
        ;;
    *)
        printf 'fake gh: unsupported: %s\n' "$*" >&2
        exit 2
        ;;
esac
SHIM
chmod +x "$WORK/bin/gh"

# Check the downloaded bytes independently, without building the compiler in
# the scratch repository. A renamed CLI can have a perfectly valid digest.
cat >"$WORK/bin/fake-digest" <<'SHIM'
#!/bin/sh
test "$#" -eq 2 && test "$1" = -c || exit 2
exec node --input-type=module - "$2" <<'CHECK'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
for (const row of readFileSync(process.argv[2], 'utf8').trimEnd().split('\n')) {
    const [hash, file] = row.split('  ')
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== hash) process.exit(1)
}
CHECK
SHIM
chmod +x "$WORK/bin/fake-digest"

version=0.0.1-seed
stage2_sums="kofun-stage2-$version-SHA256SUMS"
stage2_arm="kofun-stage2-$version-linux-aarch64"
stage2_x86="kofun-stage2-$version-linux-x86_64"
# Fixture digests of the distinct two-byte payloads x and a, each with LF.
x_sum=73cb3858a687a8494ca3323053016282f3dad39d42cf62ca4e79dda2aac7d9ac
a_sum=87428fc522803d31065e7bce3cf03fe475096631e5e07bbd7a0fde60c4cf25c7
make_fixture() {
    dir=$1
    rm -rf "$dir"
    mkdir -p "$dir/assets"
    for asset in \
        "kofun-$version.tar.gz" \
        "kofun-native-checkpoint-$version-linux-aarch64.elf" \
        "kofun-native-checkpoint-$version-linux-x86_64.elf" \
        "kofun-native-checkpoint-$version-macos-aarch64.macho" \
        "kofun-native-checkpoint-$version-macos-x86_64.macho" \
        "kofun-native-checkpoint-$version-windows-aarch64.exe" \
        "kofun-native-checkpoint-$version-windows-x86_64.exe"
    do
        printf 'x\n' >"$dir/assets/$asset"
    done
    printf '%s  kofun-%s.tar.gz\n' "$x_sum" "$version" >"$dir/assets/kofun-$version.tar.gz.sha256"
    : >"$dir/assets/kofun-native-checkpoint-$version-SHA256SUMS"
    for asset in \
        "kofun-native-checkpoint-$version-linux-aarch64.elf" \
        "kofun-native-checkpoint-$version-linux-x86_64.elf" \
        "kofun-native-checkpoint-$version-macos-aarch64.macho" \
        "kofun-native-checkpoint-$version-macos-x86_64.macho" \
        "kofun-native-checkpoint-$version-windows-aarch64.exe" \
        "kofun-native-checkpoint-$version-windows-x86_64.exe"
    do
        printf '%s  %s\n' "$x_sum" "$asset" >>"$dir/assets/kofun-native-checkpoint-$version-SHA256SUMS"
    done
    printf 'a\n' >"$dir/assets/$stage2_arm"
    printf 'x\n' >"$dir/assets/$stage2_x86"
    printf '%s  %s\n' "$x_sum" "$stage2_x86" "$a_sum" "$stage2_arm" >"$dir/assets/$stage2_sums"
    printf 'false\n' >"$dir/is_draft"
    printf 'true\n' >"$dir/is_prerelease"
    printf '12\n' >"$dir/asset_count"
}
make_fixture "$WORK/fx-ok"

run_verify() {
    fixture=$1
    shift
    ( cd "$repo" && PATH="$WORK/bin:$PATH" GH_FIXTURE="$fixture" \
        KOFUN_DIGEST_TOOL="$WORK/bin/fake-digest" RELEASE_SHA="$sha" \
        RELEASE_REPO=example/repo RELEASE_REMOTE=release-target \
        sh "$repo/release/verify-publication.sh" "$@" )
}

failures=0
note() { printf 'FAIL: release publication self-test: %s\n' "$1" >&2; failures=$((failures + 1)); }

# 1. The honest publication passes.
if ! run_verify "$WORK/fx-ok" >"$WORK/ok.out" 2>&1; then
    note 'the honest publication was refused'
    cat "$WORK/ok.out" >&2
fi

# 2. A draft is refused.
cp -r "$WORK/fx-ok" "$WORK/fx-draft"
printf 'true\n' >"$WORK/fx-draft/is_draft"
if run_verify "$WORK/fx-draft" >"$WORK/draft.out" 2>&1; then
    note 'a draft release was accepted'
fi
grep -q 'still a draft' "$WORK/draft.out" || note 'the draft refusal does not say `still a draft`'

# 3. A non-prerelease is refused.
cp -r "$WORK/fx-ok" "$WORK/fx-pre"
printf 'false\n' >"$WORK/fx-pre/is_prerelease"
if run_verify "$WORK/fx-pre" >"$WORK/pre.out" 2>&1; then
    note 'a release not marked pre-release was accepted'
fi
grep -q 'pre-release' "$WORK/pre.out" || note 'the prerelease refusal does not say `pre-release`'

# 4. The old nine-asset publication is insufficient for this release.
cp -r "$WORK/fx-ok" "$WORK/fx-count"
printf '9\n' >"$WORK/fx-count/asset_count"
if run_verify "$WORK/fx-count" >"$WORK/count.out" 2>&1; then
    note 'a short asset list was accepted'
fi
grep -q 'twelve assets' "$WORK/count.out" || note 'the count refusal does not say `twelve assets`'

# 5. A missing expected asset is refused even when the count is twelve.
cp -r "$WORK/fx-ok" "$WORK/fx-missing"
rm "$WORK/fx-missing/assets/kofun-$version.tar.gz"
printf 'x\n' >"$WORK/fx-missing/assets/kofun-$version-unexpected.bin"
if run_verify "$WORK/fx-missing" >"$WORK/missing.out" 2>&1; then
    note 'a wrong asset name was accepted'
fi
grep -q 'twelve expected names' "$WORK/missing.out" ||
    note 'the asset-name refusal does not say `twelve expected names`'

# 6. The manifest stays one line naming the archive, so only the digest differs.
cp -r "$WORK/fx-ok" "$WORK/fx-bad"
printf '%s  kofun-%s.tar.gz\n' "$a_sum" "$version" \
    >"$WORK/fx-bad/assets/kofun-$version.tar.gz.sha256"
if run_verify "$WORK/fx-bad" >"$WORK/bad.out" 2>&1; then
    note 'a digest mismatch was accepted'
fi
grep -q 'does not match its digest' "$WORK/bad.out" ||
    note 'the digest refusal does not say `does not match its digest`'

# 7. A release commit that disagrees with HEAD is refused.
if ( cd "$repo" && PATH="$WORK/bin:$PATH" GH_FIXTURE="$WORK/fx-ok" \
        KOFUN_DIGEST_TOOL="$WORK/bin/fake-digest" RELEASE_SHA=0000000000000000000000000000000000000000 \
        RELEASE_REPO=example/repo RELEASE_REMOTE=release-target \
        sh "$repo/release/verify-publication.sh" ) >"$WORK/sha.out" 2>&1; then
    note 'a release SHA that disagrees with HEAD was accepted'
fi
grep -q 'HEAD moved off' "$WORK/sha.out" || note 'the SHA refusal does not say `HEAD moved off`'

# 8. The names on GitHub must include both architectures and the CLI manifest.
#    Renaming a file in place keeps the asset count correct.
for asset in "$stage2_arm" "$stage2_x86" "$stage2_sums"; do
    cp -r "$WORK/fx-ok" "$WORK/fx-$asset"
    mv "$WORK/fx-$asset/assets/$asset" "$WORK/fx-$asset/assets/$asset.unexpected"
    if run_verify "$WORK/fx-$asset" >"$WORK/name.out" 2>&1; then
        note "a renamed $asset was accepted"
    fi
    grep -q 'twelve expected names' "$WORK/name.out" || note "wrong refusal for a renamed $asset"
done

# 9. Every listed hash is correct. Only the membership or count is wrong.
for mutation in short duplicate extra unrelated; do
    cp -r "$WORK/fx-ok" "$WORK/fx-$mutation"
    sums="$WORK/fx-$mutation/assets/$stage2_sums"
    printf '%s  %s\n' "$a_sum" "$stage2_arm" >"$sums"
    case "$mutation" in
        short) ;;
        duplicate) printf '%s  %s\n' "$a_sum" "$stage2_arm" >>"$sums" ;;
        extra) printf '%s  %s\n' "$x_sum" "$stage2_x86" "$x_sum" "kofun-$version.tar.gz" >>"$sums" ;;
        unrelated) printf '%s  %s\n' "$x_sum" "kofun-$version.tar.gz" >>"$sums" ;;
    esac
    if run_verify "$WORK/fx-$mutation" >"$WORK/manifest.out" 2>&1; then
        note "a $mutation Stage 2 manifest was accepted"
    fi
    grep -q 'must name each Linux Stage 2 CLI exactly once' "$WORK/manifest.out" ||
        note "wrong refusal for a $mutation Stage 2 manifest"
done

# 10. Mutate each executable independently, keeping the manifest intact.
for asset in "$stage2_arm" "$stage2_x86"; do
    cp -r "$WORK/fx-ok" "$WORK/fx-corrupt-$asset"
    printf 'corrupt\n' >"$WORK/fx-corrupt-$asset/assets/$asset"
    if run_verify "$WORK/fx-corrupt-$asset" >"$WORK/corrupt.out" 2>&1; then
        note "changed bytes in $asset were accepted"
    fi
    grep -q 'Linux Stage 2 CLI does not match its digest' "$WORK/corrupt.out" ||
        note "wrong refusal for changed bytes in $asset"
done

if test "$failures" -ne 0; then
    exit 1
fi
printf '%s\n' 'PASS: publication verification accepts all twelve assets, rejects bad release metadata, asset names, manifest membership, payload digests and a disagreeing SHA'
