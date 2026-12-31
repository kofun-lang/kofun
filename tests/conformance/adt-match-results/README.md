# ADT match results

Run `task adt-match-results` for the result join from
[the v2 decisions](../../../spec/adt-match-v2/PROFILE.md). The gate uses
the hosted Kofun compiler and the C seed built at O0 and O2. Its private
driver exposes the result and ownership views for comparison. The public
compiler calls the same checker before lowering.

## Result document

The first two lines identify `kofun-adt-match-results/v1` and the logical
file. The result rows refer to the match, arm and binding identities
already resolved by [the pattern pass](../adt-pattern-hir/README.md).
All ranges are half-open byte offsets in the source.

```text
result|match|position|type|mode|subject|access|start|end
arm-result|arm|kind|type-or-dash|mode-or-dash|start|end
```

A result records the destination position, the canonical type and mode,
and the subject snapshot. Positions are `let`, `assign`, `return`,
`argument` and `arm`. Nested results precede the arm that uses them.
The mode is `copy`, `read` or `take`. A constructed type preserves all
its arguments. A list records `list:` followed by the element identity.
An earlier inferred let supplies its joined type to later uses and
assignments through its binding ID.

Only continuing values contribute to a join. Each has exactly the same
identity and mode, including guarded arms. A `return` leaves the function
and has two dashes in the arm row. An error edge of `?` leaves the join,
while its successful edge supplies a value. A statement match may
terminate on every path. A value match with no continuing arm reports
`E2S30`, since the production HIR has no Never type.

The [ownership events](../adt-pattern-ownership/README.md) follow the
result facts. They contain one snapshot per match and the actual guard,
transfer, exit and cleanup edges. A taken Text payload returned directly
needs no drop on that edge. A new Text obtained by concatenation still
leaves the selected payload to drop.

## Gate and lowering boundary

The cases cover all four outer contexts, declaration and arm order,
nominal identity, substituted types, early returns, nested branches and
ownership. An independent renderer tracks the byte positions. The v2
model selects conflicts and empty joins. Mutations change one type,
mode, binding, match ID, context, exit or byte offset at a time.

Arguments include earlier blocks, labels and calls nested inside other
arms. A borrowed value remains borrowed through grouping and a mutable
parameter. A same-named function cannot mask the constructor selected by
the expected enum type.

The gate checks repeatability, relocation, the public API's primary
span and cold and existing output paths. Accepted results produce the
same C, IR and tokens across builds. A result mismatch still stops at
`E2S30` before any artifact is published. Run `task adt-match-c11` for
execution, dispatch and cleanup checks.

Eight typed examples exercise separate Core limits. Five functions have
a Bool parameter (`E2S15`), one returns `List[Text]` (`E2S157`), one
constructs a record directly in a list (`E2S32`), and one uses `?` on
an optional (`E2S190`). Their result rows and ownership edges remain
checked. Ordinary compilation keeps its IR and tokens, reports the exact
diagnostic and leaves the C destination unchanged.
Earlier syntax, coverage and ownership failures keep their precedence.
