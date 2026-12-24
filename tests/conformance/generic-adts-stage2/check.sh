#!/usr/bin/env sh
# Gate for generic-ADT execution through C11 Stage 2 (#1270).
#
# Verifies that both Stage 2 compiler halves can compile and run generic ADT
# programs with zero/one substituted payload per constructor, including:
# - Constructor resolution, construction, pass/return
# - Tag checks and payload binding/match shapes
# - Moves and cleanup (ownership)
# - Refused-layout cases (arity/kind mismatch, payload mismatch, recursive
#   infinite layout, unsupported carrier, instantiation/depth limits)
#
# Both halves must agree on exit status, diagnostic, and emitted C. The
# emitted C must build under strict C11 and produce the expected output.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/kofun-generic-adts-stage2.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
. "$ROOT/bootstrap/stage2/build.sh"
kofun_stage2_build "$ROOT" "$WORK/compiler"

node "$ROOT/tests/conformance/generic-adts-stage2/check.mjs" \
    "$WORK/compiler" "$ROOT/bootstrap/stage2/compiler.kofun" "$WORK"
