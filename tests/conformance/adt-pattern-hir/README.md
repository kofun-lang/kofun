# ADT pattern HIR

Run `task adt-pattern-hir` to exercise the production C and Kofun entries.
The standalone syntax tree, the flat exhaustiveness projection, and the
decision model each have their own gate. This analysis resolves the input
to usefulness checking. It does not decide whether a pattern is useful or
compile a general match to C.

```sh
kofun-stage2 --emit-adt-pattern-hir program.kofun out.hir src/program.kofun
```

The UTF-8 document has header `kofun-adt-pattern-hir/v1` and one pipe-separated
record per line, with a final LF. A dash means absent. Spans are half-open byte
positions in the original input. A role's display can change independently of
its semantic ID. At an ADT position a bare ASCII-uppercase name must
resolve to a constructor. At a primitive payload position an ordinary
binding such as `Present(LIMIT)` can shadow an outer parameter. An `Int`
literal carries a checked signed 64-bit decimal value, with the original
spelling available at the node's source span.

| Record | Fields in order |
| --- | --- |
| `file` | FileId of the supplied logical path |
| `match` | MatchId, resolved ADT TypeId, read or take, scrutinee BindingId, start, end |
| `arm` | ArmId, root PatternId, start, end |
| `node` | PatternId, parent, kind, resolved TypeId, ConstructorId, field path, mode, BindingId, display or literal, start, end |
| `alternative` | AlternativeId, terminal PatternId, BindingId |
| `binding` | BindingId, normalized name, resolved TypeId, field path, mode, first declaration start and end |
| `guard` | GuardId, start at the `if` keyword, end of the condition |
| `use` | arm BindingId, use start, use end |

Within one anonymous input the semantic root is `unit.kofun`. The file record
tracks source remapping separately. Nominals and primitive types reuse the
generic ADT identity preimages. A constructor uses its owner's ID and its
zero-based declaration ordinal (`.cN`). A nonempty path lists the constructor
and the payload field ordinal `:0` at each descent, separated by commas.

### Concrete payloads

For a scrutinee of type `Wrap[Int, Text]` with a constructor
`Hold(inner: Choice[B, A])`, the node inside `Hold` has the TypeId of
`Choice[Text, Int]`. A field of type `Y` in `Choice[X, Y]` then has the
primitive TypeId of `Int`. Reversing the type arguments changes both
constructed IDs. The path still names the original declarations and slots.
Two alternatives can share a binding only if its name, concrete type,
field path and access mode all agree.

The projection checks each generic declaration even if every arm uses a
wildcard. It counts distinct concrete arguments per declaration, including
applications reached only through substitution, nested type arguments or
record fields. A type parameter shadows a same-named nominal in its scope.
Primitive names are reserved. The generic ADT profile permits eight distinct
instances and a depth of eight per written type reference.

### Lexical bindings

The function owner uses the `kofun.stage2.pattern-owner/v1` frame over the
unit, LF, and function name. Matches and arms use ordinal suffixes `.mN`
and `.aN`. Pattern nodes use arm-local postorder numbers `.pN` and point
to their parent. Terminal nodes enumerate alternatives in source order
(`.oN`), including inside nested parentheses. Each arm admits at most one
binding role because each constructor has at most one field. Every occurrence
of that role shares `.b0`. A guard uses `.g0`. Ordinary lexical bindings use
the function owner and `.lN`. The binding's scope covers its own guard and
arm body up to any inner declaration that shadows it.

The scrutinee expression determines access. The nested fixture reads a
payload through two constructors and uses `match take` only on a whole
payload. Changing the parameter modes preserves both access decisions.

The [v2 profile](../../../spec/adt-match-v2/PROFILE.md) limits each match
independently. The eight-alternative limit applies across an entire arm,
including choices in groups and payloads. Each alternative contributes one cell for the
scrutinee and one per payload column. At most 64 arms times 8 alternatives
times 16 columns can reach this stage in the unary profile. The 65,536-cell
guard is therefore exercised with a reduced budget on both implementations.
The gate varies each binding fact independently and requires the different-type
and different-path fixtures to expose a name-only comparison.
