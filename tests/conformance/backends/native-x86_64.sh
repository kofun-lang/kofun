# Adapter for the Python-free direct x86-64 static ELF backend.

BACKEND_NAME=native-x86_64

# Git Bash cannot execute a Linux ELF directly. As for AArch64, keep
# the target image beside a launcher and report executor availability
# separately from the build and refusal checks.
x86_cross=false
case $(uname -s) in
    MINGW*|MSYS*)
        x86_cross=true
        QEMU_X86_64=${QEMU_X86_64:-qemu-x86_64}
        export QEMU_X86_64
        ;;
esac

backend_check_available() {
    if "$x86_cross" && ! command -v "$QEMU_X86_64" >/dev/null 2>&1; then
        printf '%s\n' 'conformance: native-x86_64 requires qemu-x86_64 on Windows'
        return 125
    fi
    return 0
}

backend_compile() {
    source=$1
    output=$2
    work=$3
    elf=$output
    if "$x86_cross"; then elf="$output.x86_64.elf"; fi

    set +e
    "$KOFUN_ROOT/bin/kofun" build "$source" \
        --target x86_64-linux \
        -o "$elf" \
        >"$work/build.stdout" 2>"$work/build.stderr"
    build_status=$?
    set -e
    if test "$build_status" -ne 0; then
        cat "$work/build.stdout" "$work/build.stderr"
        if grep -q 'unsupported Core' \
            "$work/build.stdout" "$work/build.stderr"
        then
            return 125
        fi
        return 1
    fi

    if "$x86_cross"; then
        # Check ELF64, little-endian, ET_EXEC and EM_X86_64 before the
        # runner counts a build on hosts without the emulator.
        case $(od -An -tx1 -N20 "$elf" | tr -d '[:space:]') in
            7f454c46020101??????????????????02003e00) ;;
            *) printf '%s\n' 'native-x86_64: invalid ELF image' >&2; return 1 ;;
        esac
        printf '%s\n' \
            '#!/usr/bin/env sh' \
            'exec "$QEMU_X86_64" "$0.x86_64.elf" "$@"' \
            >"$output" || return 1
        chmod +x "$output"
    fi
}
