# Adapter for the Python-free direct x86-64 static ELF backend.

BACKEND_NAME=native-x86_64

# The target is Linux ELF even on an x86-64 Windows host. The runner
# still builds every positive case and checks each refusal on these hosts.
backend_check_available() {
    case $(uname -s) in
        MINGW*|MSYS*)
            printf '%s\n' 'conformance: native-x86_64 requires a Linux ELF executor'
            return 125
            ;;
    esac
    return 0
}

backend_compile() {
    source=$1
    output=$2
    work=$3

    set +e
    "$KOFUN_ROOT/bin/kofun" build "$source" \
        --target x86_64-linux \
        -o "$output" \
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
}
