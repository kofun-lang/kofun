#!/bin/sh
set -eu
exec sh "$(dirname -- "$0")/check.sh" --bodies
