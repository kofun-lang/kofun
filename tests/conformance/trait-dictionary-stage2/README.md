# Static dictionaries on C11 Stage 2

Run `task trait-dictionary-stage2` to exercise the production compiler,
the hosted Kofun implementation and the conformance adapters. To inspect
one result directly, run these commands at the repository root.

```sh
work=$(mktemp -d)
cc -std=c11 -O2 bootstrap/stage2/compiler.c -o "$work/seed"
src=tests/conformance/trait-dictionary-stage2/ordered_slots.kofun
"$work/seed" --compile-outcome "$src" "$work/main.c" "$work/main.hir" "$work/main.tokens"
"$work/seed" --emit-trait-hir "$src" "$work/public.hir" unit.kofun
cmp "$work/public.hir" "$work/main.hir"
cc -std=c11 -O2 -Wall -Wextra -Werror -pedantic "$work/main.c" -o "$work/main"
status=0
"$work/main" || status=$?
test "$status" -eq 23
```

## Checking the dispatch

[The example](ordered_slots.kofun) declares `first` before `second` and
implements them in reverse order. In the generated C, `pick` calls slot 1
on 17 and 23, then slot 0 on that result and 42. The two functions return
different parameters. Swapping either slot gives a different exit code.

The compiler checks the same [trait HIR](../traits-production-hir/README.md)
for a projection and for execution. While checking each body it retains
private postorder rows for the definition, literal values, parameter
ordinals and resolved call sites. Only the public v1 rows appear in the
program IR. The backend checks the descriptor, instantiated signatures,
binding, chosen implementation, member order and each call's declaration
site before writing any output. The [mutation tests](mutations.mjs)
include swapping both the slot and the method ID of two same-typed calls.

Each concrete function starts a work list. A bounded call adds a function
specialization keyed by its declaration and dictionary IDs. An immutable
dictionary holds one or two constant function pointers in trait declaration
order. Calls pass its address. Repeated uses share the object. Method
dispatch loads a slot from the argument. Definitions sort by identity.
Each argument is evaluated once in source order. Integers and Booleans
pass by value, text arguments borrow from the caller, and text literals
have static lifetime. This profile requires no allocation or cleanup.

## Limits and refusals

The frontend limits still apply. Execution requires `fn main() -> Int`.
Concrete signatures and selected dictionaries use `Int`, `Bool` and `Text`.
Programs without that entrypoint, unsupported layouts and typed sidecar
requests stop at E2S244. The compiler checks even unused functions for
recursion (E2S83) and excessive depth. E2S84 limits a call chain to eight
bounded functions, a function to eight reachable instances, and a source
to 512 explicit bounded call sites. Method calls use the existing frontend
expression nesting limit. A broken checked link reports E2S238.

[The backend checks](backends.sh) run the supported Stage 2 programs and
ask Stage 1, native x86-64, native AArch64 and WebAssembly to compile the
same inputs. Each unsupported backend must refuse before producing an
executable. The [standalone C11 consumer](../trait-dictionary-c11)
provides reference observations for `Equal[Int]` and `Ordered[Int]`.
[The execution tests](check.mjs) also change implementation bodies and
run the resulting functions, so fixed callback answers cannot satisfy
the gate.
