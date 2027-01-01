# ADT match execution in Stage 2

Run `task adt-match-c11` from the repository root. This gate covers the
[C11 profile](../../../spec/adt-match-v2/PROFILE.md) for ordinary compilation.
For example, this program prints `seven`.

```kofun
type Opt[T] = | None | Some(value: T)

fn item(take v: Opt[Text]) -> Text {
    return match take v {
        Some(x) => { x },
        None => { "" },
    }
}

fn main() -> Int {
    let a: Opt[Text] = Some("seven")
    print(item(a))
    return 0
}
```

## Returning from a statement match

When every arm returns, an exhaustive statement match can end a function.
These ungrouped patterns need no extra `return` after the match.

```kofun
type Tag = | A | B

fn item(v: Tag) -> Int {
    match v {
        A => { return 3 },
        B => { return 7 },
    }
}

fn main() -> Int {
    print(item(A))
    print(item(B))
    return 0
}
```

Save this as `item.kofun` and run `bin/kofun run item.kofun`. It prints
`3` and `7` on separate lines. Use the enum binding directly, as
in `match v`. For a Bool condition, use a comparison like `match n > 0`
or name its result first. This Core profile accepts a local Bool here,
while a Bool parameter is outside its supported function signatures.
Add this function and print `sign(0)` from `main`. It returns `7`.

```kofun
fn sign(n: Int) -> Int {
    let positive: Bool = n > 0
    match positive {
        true => { return 3 },
        false => { return 7 },
    }
}
```

A guarded arm can be skipped, so cover its pattern with an unguarded arm
as well (E2S25). If a flat match ends the function, E2S19 names the
first arm that can finish without returning and gives the byte offset of
its pattern. Return there or add a return after the match.
## From checked arms to C

The compiler combines the [resolved patterns](../adt-pattern-hir/README.md),
[coverage decisions](../adt-usefulness-stage2/README.md),
[ownership trace](../adt-pattern-ownership/README.md) and
[result joins](../adt-match-results/README.md). A private plan carries the
constructor ordinals, projections, guards, bindings and exits for each arm.
A missing or inconsistent link stops lowering with `E2S235`. The public IR
and scope records keep their existing format.

The generated code snapshots the scrutinee binding once. A sequence of
unguarded, payload-free constructor tests can dispatch by tag. Nested tests,
alternatives, binding patterns and guards run in source order. The alternatives
of a single arm share one guard. If it fails, the next arm still sees the
original value. Only the selected body produces a result or transfers a
payload. A return exits through the enclosing function's cleanup.

A value passed to a function occupies the parameter selected by its label
or position. Argument expressions still run in source order. In
`consume(if test { x } else { return match v { ... } })`, the continuing
edge supplies the argument and the other edge returns a function result.
The checker validates both edges. A move into a `take` parameter on a
continuing edge prevents later use of that owner, including in a subsequent
argument. Short-circuit operands and loop conditions prepare a match only
when that operand runs.

## Evidence

* `cases.mjs` computes the expected sequence of producer, guard and body
  observations from the inputs. Both constructor orders, statement and
  value forms, every constructor and a rejected guard are exercised.
* `branches.mjs`, `continuations.mjs` and `order.mjs` check argument order,
  sibling types, early exits, loops, arithmetic failure and diagnostic spans.
  `bool-values.mjs` exercises short-circuiting and the refusal of conditional
  subject moves. The transfer cases cover borrows, moves and reuse diagnostics.
* `aggregate-order.mjs` and `text-order.mjs` put observable calls before and
  after a match in record fields, list elements, indices and concatenations.
  Record lists exercise both explicit and inferred element types.
  A failed operation or early return must skip all remaining operands.
* `check.mjs` compares the hosted compiler and two native builds on fresh
  and pre-existing output paths. `driver.c` also reuses an API context after
  a rejection and checks diagnostic spans and public products.
* `paths.mjs` probes individual checked paths, alters links and plans, and
  turns the resulting C conditions into independent assertions. The tests
  include the visit limit and nested nominal layouts.
* `runner.mjs` builds the generated C with warnings as errors at O0 and O2
  and runs another build with AddressSanitizer and UndefinedBehaviorSanitizer.
  The O0 build uses GCC's analyzer when the compiler supports it.

The ordinary Core restrictions on signatures and carriers still apply.
See the [result gate](../adt-match-results/README.md) for typed examples
that fail later in Core. Other backends have separate capability gates.
