#!/usr/bin/env sh
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
root=$(CDPATH= cd -- "$here/../../../.." && pwd)
case ${1:---generated} in
    --self-test|--generated) mode=${1:---generated} ;;
    *) echo 'usage: check.sh [--self-test|--generated]' >&2; exit 2 ;;
esac
test "$#" -le 1 || exit 2

. "$root/bootstrap/stage2/build.sh"
work=$(mktemp -d "${TMPDIR:-/tmp}/kofun-adt-layout.XXXXXXXX")
trap 'rm -r "$work"' EXIT
kofun_stage2_build "$root" "$work/compiler"
node "$here/check.mjs" "$work/compiler" "$work" "$mode"
