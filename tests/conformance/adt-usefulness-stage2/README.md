# Checking general ADT matches

Run `task adt-usefulness-stage2`. The gate invokes ordinary Stage 2
compilation through the maintained Kofun source and two C builds. It
also checks the [typed projection](../adt-pattern-hir/README.md) for each
semantic family. A projection describes the input to the check. A
redundant arm, for instance, still has a constructor identity and span.

## A nested enum with one constructor

In ordinary Stage 2 compilation, a concrete enum can have a single
constructor. A pattern can name it with a payload, as in `Wrap(One(x))`,
or without one, as in `Wrap(Only)` for `type Inner = | Only`.

```kofun
type Inner = | One(item: Int)
type Outer = | Wrap(item: Inner) | Empty

fn get(v: Outer) -> Int {
    match v {
        Wrap(One(x)) => { return x },
        Empty => { return 1 },
    }
}

fn main() {
    print(get(Wrap(One(7))))
    print(get(Empty))
}
```

Save this as `nested.kofun`. Run `bin/kofun run nested.kofun` to print
`7` and `1`. Replacing `One(x)` with `Ome(x)` in the pattern gives E2S233
at byte 125, the start of `Ome` on line 6, column 14 in this file.
Replacing the whole first arm with `Wrap(One(0)) => { return 0 },` leaves
other integers uncovered (E2S25). Restore the binding to cover them.

Generic enum declarations and KIF still require two or more constructors.

## What the checker sees

Each column has a concrete TypeId. Its cases use the declaration owner's
TypeId and the ordinal of the constructor. Each alternative is one
root-to-leaf path through typed nodes, with at most one child per
constructor. Grouping nodes preserve the original spans. A checked Int
literal contributes its normalized value to the path. The unnamed
remainder of an open column prints as `_`.

The C seed supplies these facts directly to the recursive engine in
[adt_usefulness_v2.c](../../../bootstrap/stage2/adt_usefulness_v2.c).
The Kofun source mirrors its unary specialization. Neither compiler reads
a model file or uses pattern spellings to decide which constructors
match. The separate [oracle gate](../adt-usefulness-v2/README.md) also
covers products, malformed identity graphs and model input limits outside
the grammar of this production profile.

* An alternative competes with preceding unguarded arms and earlier
  alternatives in its own arm. A guard contributes no coverage to the
  next arm, even when its expression is `true`.
* `E2S26` points to the first unreachable alternative, or the entire arm
  when it has just one alternative. Selecting an alternative only selects
  a binding on its successful path.
* `E2S25` first names an absent constructor in declaration order. Its
  payload can be any value. When every constructor occurs, the checker
  searches their payloads in declaration order. For example, with
  `Wrap(Left)` alone it reports `Empty`. Adding an unguarded `Empty`
  changes the witness to `Wrap(Right)`. Diagnostic names over 64 bytes
  are displayed as `...` and never truncated mid-scalar.
* `E2S233` rejects an unknown constructor inside an ADT payload. If you
  write `Emtpy` in the example above, the same diagnostic points to `Emtpy`
  even when that arm comes before `Wrap(One(x))`. `E2S234` rejects
  alternatives that disagree about their binding role. Existing flat
  diagnostics keep their wording and locations. In a mixed
  file the compiler checks earlier flat matches before reporting a later
  general match. The Bool and enum validators check those patterns and
  guards without requiring a value from a statement arm. If an earlier
  function header is invalid, the Core checker retains its diagnostic
  and its original token and IR outputs.
* Complete cases run with concrete arguments, including those at the
  profile limits. The gate compares C, IR and tokens across all three
  builds, then compiles the identical C once and checks the printed values.
  Coverage errors exit 1 and leave existing C, IR and token files intact.
  Syntax-only projection retains its own recovery behavior and file-wide
  bounds.

For `v: Opt[Opt[Int]]`, `Some(None)` now tests the inner constructor.
The old shadowing example in the generic ADT gate binds `Some(part)` to
return an arbitrary inner value. A local or parameter named `None` keeps
its lexical meaning. An Int payload can likewise bind a name used as a
constructor by another declaration.

## Limits

The [match profile](../../../spec/adt-match-v2/PROFILE.md) bounds a
general match at 64 constructors per enum, 64 arms, eight alternatives
per arm, 512 nodes and depth 16. The final binding counts as a node, so
`Wrap(One(x))` has depth three. The source gate reuses the projection
fixtures on each side of those limits, including two matches in a file.
The 65,536-cell limit counts the columns on each alternative, including
shared prefixes. Unary input cannot reach it before another bound.
The gate compiles an otherwise identical seed with three cells and
supplies the same bound to the Kofun entry.

The recursive engine has a separate 65,536-visit budget. The two
generated cases in [cases.mjs](cases.mjs) cost exactly 65,536 and
65,537 visits under the default profile. The second fails with `E2S235`
even though both have fewer than 512 syntax nodes. The visit counter
resets at each match. It charges queries, retained preceding rows, row
probes during specialization and witness construction.
