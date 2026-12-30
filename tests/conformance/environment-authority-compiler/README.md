# Environment reads at a pure boundary

Run `task environment-authority-compiler` for the interaction between
[RFC-0002](../../../rfcs/0002-environment-authority.md) and the
[checked effects](../effects/pure-boundary/) in Stage 2.

## What the compiler checks

A successful membership check or an unresolved dynamic key produces a
private read origin. Its operation ID, function ID and byte range come
from the [operation checker](../environment-authority-operations/).
Missing authority (E350), a denied key or a widening (E351) cannot supply
this origin. Earlier type and ownership errors retain their own spans.

The same fixed point that infers ordinary effects finds callers of the
functions containing reads. An annotated caller reaching a read gets E356
on its `fn` token. The related location covers the complete
`Environment.get(...)` expression. Prefer the first direct read, then
follow calls in source order, visiting each function once. An unrelated
recursive component, a label or a shadowing local cannot introduce an
effect. Discarding an impure result is distinct from discarding a pure
one (E2S223).

## What the gate compares

The gate reuses the operation driver, key and set boundary tests, and
independent nominal identity checks. It runs both compiler sources and
the native API at O0 and O2. It checks repeated programs in one process,
source relocation, reversed declaration and key order, populated and
empty host variables, and preservation of existing files. Modified
origins, boundary spans and messages must fail these comparisons.
The public commands and the typed sidecar replay use the same diagnostic
fixture.

`task authority-entrypoint` owns the exact root transfer.
`task environment-authority-operations` owns operation signatures and
membership. A valid program still reaches E2S10 before any authority
carrier is emitted. The read does not consult a provider and its facts
are private to one compilation. No runtime or release capability follows
from the check.
