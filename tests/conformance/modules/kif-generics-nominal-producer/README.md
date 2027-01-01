# Producing a nominal KIF v3 interface

Run `task kif-generics-nominal-producer`. The verification suite runs the
same checks inside `stage2-kif-producer` so the two formats share the CLI
build, production binary and old reader.

```sh
work=$(mktemp -d)
cat > "$work/provider.kofun" <<'KOFUN'
pub type Box[T] = { value: T }
pub type Choice[T] = | Empty | Wrap(value: Box[T]) | Count(n: Box[Int])
internal type Cache[T] = { choice: Choice[T] }
private type Scratch[T] = { item: T }
KOFUN
bin/kofun check "$work/provider.kofun" --emit-kif-v3 "$work/provider.kif"
```

This opt-in command checks a single anonymous synthetic root in edition
`kofun-2026`. The logical source path follows the existing KIF CLI mapping.
The [combined provider](../kif-generics-combined/README.md) accepts generic
records and ADTs alongside direct-return generic functions. Qualify each
as `pub`, `internal` or `private`. Unqualified declarations are private.
Every declaration is checked, including private ones. Only the first two
views have records. Public members can reach only public types, and
internal members can also reach internal types. This includes types
nested inside another application's arguments.

A declaration has one or two type parameters. A field or payload may
contain a type parameter, `Int`, `Bool`, `Text`, `Unit` or an application of
a type declared in the same module. Built-in type names remain reserved in
this profile. Constructors share one module value namespace. Each record
has its own field scope. Records are nonempty. ADTs have at least two constructors, each
with zero or one named payload. By-value cycles are rejected. A named
module, import, ordinary function, constant, ordinary type or unsupported shape
rejects the entire request with EKI02 and status 3. Use the ordinary
`--emit-kif` path for supported v2 providers.

The producer accepts up to 65,536 source bytes. It inherits the nominal
HIR bounds of 64 declarations, 256 fields per record, 64 constructors
per ADT, eight nested applications and eight distinct closed applications
per declaration. Its private sort rows have a combined 1,048,576-byte
limit before deduplication. Each includes the hex identity, kind, view
rank and complete record. This keeps the resulting envelope, record
count and reference count within the v3 codec limits.

## What the checks establish

The two compiler halves use the declaration table and checked TypeRefs
behind `--emit-generic-adt-hir`. That v1 projection retains its schema.
Outer applications become constructed records. Nested arguments retain
the nominal encoding from the type ID preimage. A shared application
appears once in the most visible view that needs it. The package digest
covers both views. Publication checks cancellation before writing a
sibling temporary file and replacing the destination.

[The independent examples](oracle.mjs) build expected documents with
the [v3 model](../../../../spec/kif-generics-v1/model.mjs). They compare
every byte, both digests, source remapping, declaration order and private
changes. [The refusal cases](refusals.mjs) exercise malformed and
unsupported graphs and every structural limit. The gate also checks
old-reader rebuild requests and preservation of existing files.

The [nominal reader](../kif-generics-nominal-reader/README.md) uses these
interfaces after source removal. Traits and re-exports remain under #1275.
