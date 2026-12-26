# Explicit generic functions in Stage 2

Run this example with `./bin/kofun run tests/conformance/generics/positive.kofun`.
It prints `42`, `true`, `ready` and `7` on separate lines. A minimal program is

```kofun
fn identity[T](value: T) -> T { return value }
fn main() {
    let answer: Int = identity[Int](42)
    print(answer)
}
```

The C11 path checks all declarations in a single file before lowering.
A type parameter belongs to its declaration and ordinal. Its spelling may
also name a value. Calls from ordinary functions specify one to eight
`Int`, `Bool` or `Text` arguments in order. Value expressions can be literals,
bindings or calls. Locals have explicit types. A value result requires a
terminal return. An omitted result and `-> Void` mean the same thing.
In this profile printing a Bool produces `true` or `false`.

Each used declaration and concrete tuple produces one function. Its name
encodes the original name's byte length, the name and the ordered tuple.
An occupied name gets an extra `x` until it is free. The generated name is
private to the compiler. Generated Core IR and tokens describe the concrete
program. Type errors retain the input byte offsets. A parameter or preceding
local named `print` shadows the statement builtin. Calling it reports E2S16
at the original call, even in a template that is never instantiated.
The typed sidecar reports these errors in the same coordinates. A successful
generic program still lacks a sidecar projection for its original bindings
(E2S175).

The standalone `task generics` checker supplies the expected signatures
and refusals. `task generic-functions-stage2` also compares both Stage 2
implementations, checks concrete C signatures with C11 `_Generic` and executes
the C under two optimization levels and sanitizers. Calls between generic
bodies require further work on instantiation closure (#1271). Their refusal
is separate from calls nested in an ordinary caller's arguments. Modes,
inference, bounds, cross-unit templates and the full RFC 0017 execution
profile are outside this checkpoint.

## Replay on a Linux host

The Linux Actions workflow builds a static Stage 2 compiler for each of
`x86_64` and `aarch64`. Its input is the checked-in C seed. To reuse the
tested binary, download the matching release file and the Stage 2 checksum
manifest, verify the checksum for your architecture and set the executable
bit. The example below assumes both files are in the checkout root and
uses the version of the same checkout.

```sh
set -eu
binary="kofun-stage2-$(cat VERSION)-linux-$(uname -m)"
test -f "$binary"
grep -F "  $binary" "kofun-stage2-$(cat VERSION)-SHA256SUMS" | sha256sum -c -
chmod +x "$binary"
./"$binary" --compile-outcome tests/conformance/generics/positive.kofun example.c example.ir example.tokens
cc -std=c11 -O2 example.c -o example
./example
```

The example needs only the system C library. Some other programs need
runtime sources when compiling the generated C. For example, Decimal uses
`decimal_v1.c` and `decimal_v1.h`. Extract the source archive from the
same release, set `src` to its root directory and pass
`-I"$src/bootstrap/stage2"` to the C compiler. In the matching checkout
you can use `-Ibootstrap/stage2`.

For the entire corpus, run the command below on the build host.

```sh
sh tests/conformance/generic-functions-stage2/check.sh --export "$PWD/cases.json"
```

Copy `cases.json`, `check.mjs`, `instances.mjs` and the verified executable to
the target. With Node, a C11 compiler and ASan/UBSan available, run
`node check.mjs cases.json ./build ./kofun-stage2` after naming the executable
`kofun-stage2`. This recompiles only the small example programs.
