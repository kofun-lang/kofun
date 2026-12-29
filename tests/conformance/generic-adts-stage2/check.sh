#!/usr/bin/env sh
# Reuse one compiler for the execution tests and the independent layout probe.
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$HERE/../../.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/kofun-generic-adts-stage2.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
. "$ROOT/bootstrap/stage2/build.sh"
kofun_stage2_build "$ROOT" "$WORK/compiler"

node "$HERE/check.mjs" "$WORK/compiler" "$ROOT/bootstrap/stage2/compiler.kofun" "$WORK"
mkdir "$WORK/layout"
node "$HERE/layout/check.mjs" "$WORK/compiler" "$WORK/layout" --generated
