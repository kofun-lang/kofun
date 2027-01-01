# Run a root-aware C11 program

The compiler could already check the transfer into `main`, but stopped
before emitting C. A Stage 2 C11 program can now opt in to one runtime
root per invocation. The entrypoint owns it until the program returns.
The runtime handles cleanup even if the body never uses the root.

From the repository root, try the exact entrypoint in a temporary directory.
Use separate files for the source, C output and executable. Pass arguments
to the executable after building it.

```sh
work=$(mktemp -d) &&
cat >"$work/app.kofun" <<'KOFUN' &&
fn main(take root: RootAuthority) -> Int {
    let words = args()
    if len(words) == 0 { return 2 }
    print(words[0])
    return 0
}
KOFUN
bin/kofun check "$work/app.kofun" &&
bin/kofun build "$work/app.kofun" --emit-c "$work/app.c" -o "$work/app" &&
"$work/app" hello
```

The program prints `hello` and exits 0. Run `"$work/app"` without the word
to take the early return and exit 2. Keep the `&&` when rebuilding. A
failed build can leave an older executable in place. `args()` keeps its
[existing C11 meaning](../../../spec/c11-command-io-v1.md). This example
uses no resource grant.

Use one entrypoint. Keep `fn main() -> Int` if you do not need a root.
It emits no root storage or cleanup. The opt-in form requires the name
`root`, the `take` mode, the type `RootAuthority` and an `Int` result.

If the declaration fails to check, compare it with the full signature in
the example.

- E2S15 can say that `main` must have zero parameters. With `take root: Int`,
  change the parameter type to `RootAuthority` to keep the opt-in form.
- E2S10 points at `RootAuthority` even if the name, mode or result differs.
- Omitting the mode requests a copy and causes E353. Of the modes listed
  there, only `take` works for this entrypoint.

Helpers cannot receive the root yet. Even a well-typed transfer to a
helper stops at E2S10. A type or ownership error in the call can be
reported first. No environment, process or directory operation is added
here.

## What the runtime checks

The [entrypoint gate](../authority-entrypoint/) checks the existing
private transfer and exit facts. The compiler completes that check before
lowering the original body. The normal and failure exits use the same
cleanup paths as other owned parameters. The wrapper reports failure if
an owner remains and retires it once as a backstop. Process abort and
trusted runtime failure have no user cleanup guarantee.

A checked edit borrow needs both the current owner slot and the invocation
generation supplied at entry. Copying the slot or reusing its address in a
later invocation cannot supply both. The generation stops at its maximum.
The identity stays private to the generated translation unit. The C
runtime and its storage are trusted. There is no public constructor, FFI
representation or serialized handle.

Run `task root-authority-runtime` to compare both compilers and execute
the generated programs. A temporary copy of the generated C also runs
inside [the probe](probe.c) at two optimization levels. The probe counts
transitions, forces issuance and cleanup failures, checks 10,000 launches
in one process and reuses a single slot across 64 invocations. The gate
checks refusal on native ELF, `wasm32` and `wasm32-hostabi1`. The existing
[WASI command profile](../../../spec/wasi-command-projection-v1/PROFILE.md)
has its own entrypoint.
