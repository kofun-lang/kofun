#!/usr/bin/env sh
# Refusal cases for generic-ADT execution (#1270). Not yet part of `verify`.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/kofun-generic-adt-refusals.XXXXXX")
trap 'rm -rf "$WORK"' EXIT HUP INT TERM
. "$ROOT/bootstrap/stage2/build.sh"
kofun_stage2_build "$ROOT" "$WORK/compiler"

node "$ROOT/tests/conformance/generic-adts-stage2/refusals/check.mjs" "$WORK/compiler" "$WORK"
