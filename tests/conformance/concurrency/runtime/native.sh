#!/bin/sh
# Compile both direct ELF targets. Use the host ISA or a matching QEMU runner.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/../../../.." && pwd)
cd "$ROOT"
exec node tests/conformance/concurrency/runtime/native/run.mjs
