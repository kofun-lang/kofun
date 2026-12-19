#!/usr/bin/env sh
# #1826. The first governed-delegation artifact: a Stage 2 Core program emits
# an effect plan in the exact byte format spec/effects/effect-plan-v1.md pins,
# and a committing program accepts the plan only when its digest matches the
# approved constant.
#
# The plan lists the effects a decision program would perform, each with the
# inverse entry that names its undo. It performs nothing: write_text is the
# only host operation, and its target is the plan itself. Six things are
# proved here, each one the spec names:
#
#   1. the emitter lowers through the C11 Core path -- the emitted C names
#      `kofun_write_text` and `KofunTextList` -- and compiles under
#      `-std=c11 -O2 -Wall -Wextra -Werror -pedantic`;
#   2. the plan's bytes are identical across -O0 and -O2 builds and across
#      repeated runs, and `bin/kofun digest` -- the tool the repository's own
#      manifests are verified with -- agrees with sha256sum on them;
#   3. both halves of the Stage 2 pair lower the emitter identically;
#   4. the plan's shape is what the format says: header, adjacent
#      effect/inverse pairs over the bounded vocabulary, `end`, every line
#      newline-terminated, nothing else;
#   5. the committer commits the reviewed bytes, refuses a one-byte mutation
#      inside a verb, refuses a one-byte tail after `end`, and each refusal
#      prints exactly the pinned protocol line and exits 1;
#   6. a decision too large for the Core path's 255-byte Text ceiling is
#      refused by name at runtime (R021) and writes no plan, so an oversized
#      decision cannot emit a truncated plan that reads as complete.
#
# The approved digest is baked here rather than derived from the emitter's
# output: the gate is the reviewer's stand-in, approving exact bytes, so an
# emitter drift fails here rather than re-approving itself.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
CASES="$ROOT/tests/conformance/effect-plan"
WORK=${KOFUN_EFFECT_PLAN_WORK:-"$ROOT/build/${KOFUN_GATE_WORK_NAMESPACE:+$KOFUN_GATE_WORK_NAMESPACE/}effect-plan"}
CC=${CC:-cc}
. "$ROOT/bootstrap/stage2/build.sh"

fail() {
    printf '%s\n' "FAIL: effect plan: $1" >&2
    exit 1
}

command -v "$CC" >/dev/null 2>&1 || fail 'a C11 compiler is required'
command -v node >/dev/null 2>&1 || fail 'node is required for the pair check'
command -v sha256sum >/dev/null 2>&1 || fail 'sha256sum is required for byte identity'
case $WORK in
    */effect-plan|*/effect-plan.*) ;;
    *) fail "work directory must end in effect-plan[.suffix]: $WORK" ;;
esac
rm -rf "$WORK"
mkdir -p "$WORK/run-o2" "$WORK/run-o0" "$WORK/run-again" "$WORK/pair" "$WORK/commit" "$WORK/over"

COMPILER="$WORK/kofun-stage2"
kofun_stage2_build "$ROOT" "$COMPILER"

APPROVED=6fafd068b0552d0ce9a63aff0af7eb898be059fc6bb1c7507ce22d96b717e35b
REFUSAL='refused: effect plan digest does not match the approved plan'

# ----------------------------------------------------- 1. the emitter builds
#
# `--compile-outcome` writes the C only on success, so a positive program
# that refused would fail here rather than at the run.
"$COMPILER" --compile-outcome \
    "$CASES/emit_plan.kofun" "$WORK/emit.c" "$WORK/emit.ir" "$WORK/emit.tokens" \
    >"$WORK/emit.build.stdout" 2>"$WORK/emit.build.stderr" ||
    fail 'emit_plan.kofun did not compile'
test ! -s "$WORK/emit.build.stderr" ||
    fail 'emit_plan.kofun wrote internal stderr'
grep -q 'kofun_write_text' "$WORK/emit.c" ||
    fail 'the emitted C does not name kofun_write_text'
grep -q 'KofunTextList' "$WORK/emit.c" ||
    fail 'the emitted C does not name KofunTextList'
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
    "$WORK/emit.c" -o "$WORK/emit-o2" 2>"$WORK/emit-o2.cc" ||
    fail "emit_plan.kofun emitted C that does not compile: $(head -n 1 "$WORK/emit-o2.cc")"
"$CC" -std=c11 -O0 -Wall -Wextra -Werror -pedantic \
    "$WORK/emit.c" -o "$WORK/emit-o0" 2>"$WORK/emit-o0.cc" ||
    fail "emit_plan.kofun emitted C that does not compile at -O0: $(head -n 1 "$WORK/emit-o0.cc")"

# ------------------------------------------------- 2. byte-identical plans
(cd "$WORK/run-o2" && "$WORK/emit-o2") || fail 'the emitter failed at -O2'
test -f "$WORK/run-o2/plan.txt" || fail 'the emitter wrote no plan at -O2'
(cd "$WORK/run-o0" && "$WORK/emit-o0") || fail 'the emitter failed at -O0'
test -f "$WORK/run-o0/plan.txt" || fail 'the emitter wrote no plan at -O0'
(cd "$WORK/run-again" && "$WORK/emit-o2") || fail 'the emitter failed on a repeated run'
test -f "$WORK/run-again/plan.txt" || fail 'the emitter wrote no plan on a repeated run'

HASH_O2=$(sha256sum "$WORK/run-o2/plan.txt" | cut -d' ' -f1)
HASH_O0=$(sha256sum "$WORK/run-o0/plan.txt" | cut -d' ' -f1)
HASH_AGAIN=$(sha256sum "$WORK/run-again/plan.txt" | cut -d' ' -f1)
test "$HASH_O2" = "$HASH_O0" || fail 'the -O0 and -O2 plans differ'
test "$HASH_O2" = "$HASH_AGAIN" || fail 'repeated runs produce different plans'
KOFUN_HASH=$("$ROOT/bin/kofun" digest "$WORK/run-o2/plan.txt" | cut -d' ' -f1) ||
    fail 'bin/kofun digest failed on the plan'
test "$KOFUN_HASH" = "$HASH_O2" ||
    fail 'bin/kofun digest and sha256sum disagree on the plan'
test "$HASH_O2" = "$APPROVED" ||
    fail "the emitted plan drifted from the approved bytes: $HASH_O2"

# ------------------------------------------------------ 3. the pair check
node "$CASES/pair.mjs" "$COMPILER" "$WORK/pair" "$CASES/emit_plan.kofun" ||
    fail 'the two halves do not lower the emitter identically'

# ------------------------------------------------------- 4. the plan shape
awk '
    NR == 1 { if ($0 != "kofun-effect-plan/v1") exit 3; header = 1; next }
    { if (!header) exit 3 }
    { lines++ }
    $0 == "end" { tail = lines; next }
    $0 ~ /^effect [a-z0-9/-]+ [a-z0-9/-]+$/ { effects++; pending_effect = $3; next }
    $0 ~ /^inverse [a-z0-9/-]+ [a-z0-9/-]+$/ {
        inverses++
        if (pending_effect == "" || pending_effect != $3) exit 4
        pending_effect = ""
        next
    }
    { exit 5 }
    END {
        if (!tail) exit 6
        if (effects != inverses || effects == 0) exit 7
        if (pending_effect != "") exit 4
    }
' "$WORK/run-o2/plan.txt" || fail 'the plan shape is not the pinned format'
test "$(tail -c 1 "$WORK/run-o2/plan.txt")" = "" ||
    fail 'the plan does not end with a newline'
LC_ALL=C grep -q '[^[:print:]]' "$WORK/run-o2/plan.txt" &&
    fail 'the plan is not printable ASCII'

# --------------------------------------------------------- 5. the commit
OBSERVED=$HASH_O2
sed "s|@@DIGEST@@|$OBSERVED|" "$CASES/commit_plan.kofun.in" >"$WORK/commit/commit_plan.kofun"
cp "$WORK/run-o2/plan.txt" "$WORK/commit/plan.txt"
(cd "$WORK/commit" && KOFUN_STAGE2_BUILD_DIR="$WORK/kofun-build" "$ROOT/bin/kofun" build commit_plan.kofun -o commit.bin --emit-c commit.c) >"$WORK/commit.build.stdout" 2>"$WORK/commit.build.stderr" ||
    fail "the committer did not build: $(head -n 1 "$WORK/commit.build.stdout")"
(cd "$WORK/commit" && ./commit.bin) >"$WORK/commit.run.stdout" 2>"$WORK/commit.run.stderr" ||
    fail 'the committer refused the approved plan'
test "$(cat "$WORK/commit.run.stdout")" = "committed" ||
    fail 'the committer did not print its named success line'

cp "$WORK/run-o2/plan.txt" "$WORK/commit/plan.txt"
printf 'x' | dd of="$WORK/commit/plan.txt" bs=1 seek=30 conv=notrunc 2>/dev/null
set +e
(cd "$WORK/commit" && ./commit.bin) >"$WORK/commit.mutated.stdout" 2>"$WORK/commit.mutated.stderr"
MUTATED=$?
set -e
test "$MUTATED" -eq 1 || fail 'a one-byte mutation inside a verb was not refused with exit 1'
test "$(cat "$WORK/commit.mutated.stdout")" = "$REFUSAL" ||
    fail 'the refusal line is not the pinned bytes'

cp "$WORK/run-o2/plan.txt" "$WORK/commit/plan.txt"
printf 'x' >>"$WORK/commit/plan.txt"
set +e
(cd "$WORK/commit" && ./commit.bin) >"$WORK/commit.tail.stdout" 2>"$WORK/commit.tail.stderr"
TAIL=$?
set -e
test "$TAIL" -eq 1 || fail 'a one-byte tail after end was not refused with exit 1'
test "$(cat "$WORK/commit.tail.stdout")" = "$REFUSAL" ||
    fail 'the tail refusal line is not the pinned bytes'

# ---------------------------------------------------- 6. the Text ceiling
"$COMPILER" --compile-outcome \
    "$CASES/emit_over_bound.kofun" "$WORK/ob.c" "$WORK/ob.ir" "$WORK/ob.tokens" \
    >"$WORK/ob.build.stdout" 2>"$WORK/ob.build.stderr" ||
    fail 'emit_over_bound.kofun did not compile'
"$CC" -std=c11 -O2 -Wall -Wextra -Werror -pedantic \
    "$WORK/ob.c" -o "$WORK/ob-o2" 2>"$WORK/ob-o2.cc" ||
    fail "emit_over_bound.kofun emitted C that does not compile: $(head -n 1 "$WORK/ob-o2.cc")"
set +e
(cd "$WORK/over" && "$WORK/ob-o2") >"$WORK/over.stdout" 2>"$WORK/over.stderr"
OVER=$?
set -e
test "$OVER" -eq 1 || fail 'the over-bound emitter did not exit 1'
test ! -s "$WORK/over.stdout" || fail 'the over-bound emitter printed to stdout'
grep -Fqx 'error[R021]: bounded Text concatenation exceeds 255 bytes' "$WORK/over.stderr" ||
    fail 'the over-bound emitter is not refused by the registered R021 line'
test ! -f "$WORK/over/plan.txt" || fail 'the over-bound emitter wrote a plan'

printf '%s\n' "ok: effect plan: emission, byte identity, pair, shape, commit, refusals, ceiling"
