#!/bin/sh
set -eu

# The declared-input side of B6 (#1114):
#
#     sh bootstrap/selfhost/declare-inputs.sh OUTPUT
#
# Writes one versioned manifest naming every file an independent builder must
# obtain to reproduce the generation chain, each with a content digest, plus
# the toolchain the recorded C digests were produced with and what a builder
# should conclude from a mismatch.
#
# This is the acquisition set, not the build. It answers "what do I need, and
# how do I know I have the right bytes" — the question `provenance.tsv` cannot
# answer, because that file describes a build that already happened in a
# checkout the reproducer is trying to establish rather than assume.
#
# Every digest here is computed with the same helpers the generation gates
# read, so the manifest cannot drift from what they verify.

fail() {
    printf '%s\n' "FAIL: selfhost declared inputs: $*" >&2
    exit 1
}

test "$#" -eq 1 ||
    fail "usage: sh bootstrap/selfhost/declare-inputs.sh OUTPUT"
case "$1" in
    /*) output=$1 ;;
    *) output=$PWD/$1 ;;
esac

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH= cd -- "$script_dir/../.." && pwd)
cd "$repo_root"

. "$repo_root/bootstrap/selfhost/generations-lib.sh"

kofun_generations_toolchain

# Every file the chain reads, by role. A builder that has exactly these, at
# these digests, has the acquisition set; anything else in the checkout is not
# an input to this proof.
declare_file() {
    role=$1
    path=$2
    test -f "$path" || fail "declared input \`$path\` is missing"
    printf 'input|role=%s|path=%s|sha256=%s\n' \
        "$role" "$path" "$(digest_of "$path")"
}

mkdir -p "$output"
work="$output/.declare.$$"
trap 'rm -rf "$work"' EXIT HUP INT TERM
mkdir -p "$work"

{
    printf 'schema|kofun.selfhost-declared-inputs/v2\n'
    printf 'acquisition_identity_schema|kofun.selfhost-b6-acquisition/v1\n'
    printf 'criterion|%s\n' "$KOFUN_GENERATIONS_CRITERION"
    printf 'normalized_environment|%s\n' "$KOFUN_GENERATIONS_ENVIRONMENT"
    printf 'host_compiler_flags|%s\n' "$kofun_generations_flags"
    # The toolchain the recorded C digests were produced with, and what a
    # mismatch means. Without this a reproducer cannot tell a defect from an
    # undeclared input.
    printf 'recorded_with|%s\n' "$compiler_identity"
    printf 'toolchain_policy|%s\n' \
        'the generated C digests are deterministic and expected to reproduce under any conforming C11 compiler; the executable digests are not, and a mismatch there is a toolchain difference rather than a defect'
    printf 'offline|%s\n' \
        'no network access is required after the acquisition set below is obtained'

    declare_file canonical-source bootstrap/stage1/compiler.kofun
    declare_file trusted-seed bootstrap/stage2/compiler.c
    declare_file c1-evidence bootstrap/selfhost/driver/S.c
    declare_file profile bootstrap/selfhost/profile.meta
    declare_file profile bootstrap/selfhost/profile.tsv
    declare_file manifest bootstrap/manifest.json
    declare_file b6-policy bootstrap/selfhost/b6/POLICY.md
    declare_file b6-policy bootstrap/selfhost/b6/producer-identities.tsv
    declare_file sums bootstrap/stage1/SHA256SUMS
    declare_file sums bootstrap/stage2/SHA256SUMS

    # Both sums files are verified with the pre-build C seed verifier
    # (`kofun_seed_digest_build` over `sha256_tool.c`), which reads every file
    # they list, so every listed file is an input whether or not the chain
    # names it directly. Omitting these two made the acquisition set
    # insufficient: a builder who obtained exactly the manifest failed at
    # `bootstrap/stage1/SHA256SUMS does not match the checkout` before
    # compiling anything.
    declare_file sums-member bootstrap/stage1/compiler.c
    declare_file sums-member bootstrap/stage2/compiler.kofun

    # The trusted seed is one translation unit spread over several files: it
    # `#include`s its siblings and the Unicode runtime by relative path, and
    # that runtime in turn includes the vendored utf8proc. A seed that cannot
    # be compiled is not an acquisition set, so the whole translation unit is
    # declared rather than only its entry file.
    declare_file seed-unit bootstrap/stage2/adt_usefulness_v2.c
    declare_file seed-unit bootstrap/stage2/decimal_v1.c
    declare_file seed-unit bootstrap/stage2/decimal_v1.h
    declare_file seed-unit bootstrap/stage2/scoped_c11.h
    declare_file seed-unit bootstrap/stage2/scoped_program.h
    for script in bootstrap/selfhost/generations-lib.sh \
        bootstrap/selfhost/build-a1-a2.sh \
        bootstrap/selfhost/check-a1-a2.sh \
        bootstrap/selfhost/check-fixed-point.sh \
        bootstrap/stage2/build.sh \
        bootstrap/stage2/semantic-objects.sh \
        bootstrap/digest/command.kofun.in \
        bin/kofun; do
        declare_file command "$script"
    done
    # `bin/kofun digest` computes every digest the chain compares (#1455), so a
    # reproducer needs the sources it builds itself from: the dispatcher, the
    # command source and the entire declared, digest-pinned include catalog. The C
    # seed verifier below stays because the pre-build checks still build it
    # (#1668); declaring the command without these reproduces nothing, because
    # the B6 gate copies exactly the declared set into a clean tree.
    declare_file seed-unit bootstrap/stage2/include_bundle.c
    declare_file command bootstrap/stage2/includes-v1.tsv
    declare_file command bootstrap/stage2/includes-v1.files
    while IFS= read -r include_file; do
        declare_file command "$include_file"
    done <bootstrap/stage2/includes-v1.files
    declare_file seed-unit bootstrap/stage2/sha256_tool.c
    declare_file seed-unit bootstrap/stage2/sha256.c
    declare_file seed-unit bootstrap/stage2/sha256.h
    for header in unicode/*.h; do
        declare_file runtime "$header"
    done
    declare_file runtime unicode/kofun_unicode.c
    declare_file runtime unicode/kofun_unicode_tables.inc
    for vendored in vendor/utf8proc/utf8proc.c \
        vendor/utf8proc/utf8proc_data.c \
        vendor/utf8proc/utf8proc.h; do
        declare_file vendored "$vendored"
    done
    for source in bootstrap/selfhost/driver/corpus_*.kofun; do
        declare_file corpus "$source"
    done

    # Pinned emissions and goldens. `check-a1-a2.sh` reads corpus_answer.c and
    # corpus_answer.stdout unconditionally; `build-a1-a2.sh` compares each
    # other `corpus_*.c` only when the file is present, so a builder missing
    # them does not fail — the proof quietly checks less, which is worse.
    for evidence in bootstrap/selfhost/driver/corpus_*.c; do
        declare_file corpus-evidence "$evidence"
    done
    for golden in bootstrap/selfhost/driver/corpus_*.stdout; do
        declare_file corpus-golden "$golden"
    done

    # The two set digests the generation gates verify, so a builder can check
    # the corpus and runtime sets as wholes rather than file by file.
    printf 'set|name=corpus|sha256=%s\n' "$(corpus_digest)"
    printf 'set|name=runtime-headers|sha256=%s\n' "$(runtime_digest)"

    # The reconstruction command names a declared file, not a task. `task
    # selfhost-fixed-point` is the same proof and is what a contributor in a
    # checkout runs, but Taskfile.yml and go-task are neither declared inputs
    # nor obtainable from this manifest, so naming it left a builder holding
    # the acquisition set with a command they could not run.
    printf 'reconstruct|%s\n' 'sh bootstrap/selfhost/check-fixed-point.sh OUTPUT'
} >"$work/declared-inputs.tsv"

# `bootstrap/selfhost/b6/closure-registry.json` is intentionally absent. It is
# the versioned status/attestation join selected by #1530, never a build input
# and never part of the external run's subject.
if grep -F 'bootstrap/selfhost/b6/closure-registry.json' \
    "$work/declared-inputs.tsv" >/dev/null
then
    fail "the non-input B6 closure registry entered the acquisition set"
fi

count=$(grep -c '^input|' "$work/declared-inputs.tsv")
test "$count" -gt 0 || fail "the manifest declares no input"

rm -f "$output/declared-inputs.tsv"
cp "$work/declared-inputs.tsv" "$output/declared-inputs.tsv"

printf 'PASS: %s declared inputs recorded with content digests\n' "$count"
printf 'PASS: the corpus and runtime-header set digests match the generation gates\n'
printf 'PASS: the toolchain the recorded C digests came from is stated, with what a mismatch means\n'
