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

The C11 specializer checks one file before lowering. Ordinary and
parameterized records and enums may appear before, after or between functions.
The following program prints `42`.

```kofun
type Event[T,E] = | Next(value: T) | Error(problem: E) | Complete
fn number() -> Int {
    let event: Event[Int,Bool] = Next(42)
    match event {
        Next(value) => { return value },
        Error(problem) => { return 2 },
        Complete => { return 3 },
    }
    return 0
}
fn pass[T](take item: T) -> T { return item }
fn main() { print(pass[Int](number())) }
```

An ordinary helper may take scalar arguments supported by Core and return
a scalar result. It starts with one explicitly typed `let` binding for a
record or enum, with or without type arguments. The helper can read a
field or match the local. Its result may be a scalar field, a bound payload,
an arithmetic expression or a comparison. Additional bindings, printing
and calls to other functions in the file are outside this form. The
ordinary compiler checks the local and its uses before specialization,
even when no call reaches the helper. Type arguments for generic functions
remain scalar. The standalone function oracle accepts only function
declarations.

A type parameter belongs to its declaration and ordinal. Its spelling may
also name a value. Calls specify one to eight type arguments. Ordinary callers supply
`Int`, `Bool` or `Text`. A generic body may also use a parameter of
the enclosing function, in any order. Value expressions can be literals,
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

Every ordinary function starts a search of its checked calls. A generic
body enters that search only with a concrete tuple. For example, in
[`nested.kofun`](nested.kofun), `outer[Int](42)` instantiates `inner[Int]`
via `inner[T](value)`. The two functions print one result, `42`. Changing
the order of the declarations or the roots leaves the set of concrete
signatures unchanged. Recursion through a generic declaration is E2S83.
A ninth tuple for one declaration or a ninth nested specialization on one
path is E2S84, even if a shorter path has already reached that instance.
Nesting a call in a value expression has a separate depth limit of 64.

The C11 path preserves `read` and `take` in the concrete parameter bindings.
A positional `take` of a bare `Text` binding transfers its use. Passing a
borrow to that slot is E2S122. Reading or moving the binding again is E2S123
with both original byte spans. A long name may be omitted to preserve those
spans in the diagnostic event. The regular Text runtime owns the backing
storage. Copyable scalars keep their ordinary value semantics. An `edit`
parameter in a generic signature still reports E2S175. Inference, trait
bounds, cross-unit templates and additional carriers remain outside this
checkpoint.

If two positional arguments contain calls, their results are assigned to
typed slots in source order before passing them to the C function.
The same rule applies to ordinary scalar calls. An ordinary comparison
keeps its existing failure checks between the arguments. In ordinary calls,
parentheses preserve the identity of a whole Text binding. A pipeline binds
its subject to the first parameter before resolving explicit arguments.

The standalone `task generics` checker supplies the scoped type substitutions.
`task generic-functions-stage2` follows those substitutions independently,
checks which concrete function calls which other function, and verifies the
signatures with C11 `_Generic`. For the mode cases the oracle receives the
same source with the mode prefixes removed. The gate checks the actual
binding modes in production IR and compares execution and refusals with
ordinary functions. It runs strict C11 at O0 and O2, ASan/UBSan and a GCC
analyzer when available. Replaying the Text calls with fresh allocations
checks that storage survives the call and can be reclaimed once after
success or failure.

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
