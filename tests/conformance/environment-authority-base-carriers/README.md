# Pass environment values between C11 helpers

Stage 2 could check the types in an environment helper but stopped before
emitting its body. In a [root-aware program](../root-authority-runtime/README.md)
you can now compile whole values, forward them to another helper and
unpack a successful result. No host environment is needed to test the
lifetime of a key, a list, a read result or an authority.

From the repository root, build [the example](helpers.kofun) and run the
focused test. The example's `main` returns zero. The test supplies the
inputs to its helpers inside a live invocation.

```sh
work=$(mktemp -d) &&
bin/kofun build tests/conformance/environment-authority-base-carriers/helpers.kofun \
    -o "$work/app" --emit-c "$work/app.c" &&
"$work/app" &&
task environment-authority-base-carriers
```

## Writing helpers

Use the exact entrypoint `fn main(take root: RootAuthority) -> Int`.
The ordinary zero-argument entrypoint keeps its existing type restrictions.
This step provides transport. It gives the source program no constructor,
grant operation, provider, serializer or access to the process environment.

- Pass a list by value for an independent copy, or use `take` on the
  parameter and the argument to transfer it. `len` sees the actual number
  of elements. The carrier enforces no 64- or 256-element bound.
- For `Result[EnvironmentKey, InvalidEnvironmentKey]` and
  `Result[Option[Text], EnvironmentReadError]`, use a statement `match`
  with both variants and a block in each arm. Use `match take` to extract
  the active payload once. An ordinary match uses an independent copy.
  The nested match in `readSize` distinguishes absent and empty text.
- Transfer an authority with `pass(take a)`, bind the returned value with
  `let b = pass(take a)`, or move directly with `let b = take a`.
  A whole return transfers the live value. In `byPath`, each branch can
  transfer the same local because the first branch returns. A later use
  is rejected if any continuing path already transferred that value.
  The static checker still rejects an explicitly annotated authority
  local (E352). The test caller can pass a borrowed authority. Source
  reborrows, guarded and value matches, `?` and implicit exits are
  outside this helper subset. Unsupported shapes can stop at E2S236.

## What the gate observes

The two Stage 2 compilers must agree on the C, token and IR files. The
test runs the unmodified build, then instruments the same C translation
unit at two optimization levels. [Value tests](leaves.c) supply bytes and
tags directly, including inactive payloads, allocation failures and
lists of length 0, 1, 256, 257 and larger. They make no grammar, encoding
or authorization decision.

[Authority tests](handle.c) use a counted, reusable cell as the only test
payload. A successful construction takes the cell from the caller. A
refusal leaves the same cell with the caller. The generation and owning
slot are checked against the root invocation. [The entry probe](probe.c)
checks ordinary, early and failed exits, then reverses release order and
omits each release separately. It distinguishes a normal root release
from cleanup during a failed invocation, then repeats the successful path.

Native ELF and both Wasm profiles must refuse this program without
publishing or replacing the destination. All carrier layouts, test
injection points and cleanup records are private to this test and C11
lowering.
