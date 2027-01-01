# Source-free KIF v3 nominal lookup

Run `task kif-generics-nominal-reader`. The gate shares the production
compiler and the v2 compatibility checks with `stage2-kif-producer`. It
builds the nominal reader at O0 and O2. The provider is removed before
each lookup. The consumer reads only the artifact and a trusted request.

## Query

`bootstrap/stage2/kif_nominal.h` exposes `kofun_kif_nominal_lookup`.
Pass the provider package and module IDs from the resolved dependency,
the caller's package ID, the declaration spelling and kind, a member
name and one or two ordered closed TypeRefs. A TypeRef uses the nominal
HIR encoding of a primitive or a nominal application, including its
ordered arguments. The query has no file path or source-text parameter.

For a declaration `pub type Box[T] = { value: T }`, the field of
`Box[Int]` has the primitive Int ID. For
`pub type Pick[T] = | Empty | Full(item: Box[T])`, `Pick[Bool].Full`
returns the constructed ID and the complete TypeRef for `Box[Bool]`.
An empty constructor returns a zero-length type. A Unit payload has a
nonempty TypeRef. Answers also carry the declaration ID, ordered binder
IDs, instantiated receiver ID, visibility and zero-based member ordinal.
The reader checks all receiver arguments for visibility, including
nested arguments unused by an empty constructor or a Unit payload.

On failure the query leaves the entire caller-provided answer untouched.
The test driver writes its own binary projection in a single commit only
after a successful query. The driver format is private to this gate.

## Checks before a lookup

- Verify edition, compatibility, both identities and digests, record order
  and framing. Validate all records, even in the package-only section
  during an external lookup. Only the owning package can use that section.
  For a [combined provider](../kif-generics-combined/README.md) this includes
  every function signature and its unique checked body template.
- Recompute binder and application IDs. Check owner, ordinal, field and
  constructor uniqueness, by-value edges, canonical primitive IDs,
  visibility at every nested reference and the most visible use of each
  shared application. Detect cycles over the complete declaration graph.
- The wire declaration contains a SymbolId and shape. It omits the source
  spelling. Derive both candidate IDs for the requested name from the
  trusted module. Reject a conflicting pair of shapes. Also derive both
  IDs for every reserved type name, including unqueried declarations.
  Arbitrary source spellings and binder names cannot be recovered from
  these IDs.
- Enforce the [provider bounds](../kif-generics-nominal-producer/README.md).
  Each lookup starts a separate consumer instantiation budget. An internal
  edit cannot exhaust a caller's budget for the same public declaration.
  Substitution checks all direct members of the concrete receiver.

## Evidence

`fixtures.mjs` computes answers from the nominal HIR identity model.
`invalid.mjs` builds invalid documents with fresh semantic digests so a
digest check alone cannot pass the gate. `controls.mjs` builds three
single-change variants in the work directory. Each must reproduce the
specified wrong answer. The gate also checks an in-memory success, failure
and repeat success, source remapping, declaration order, cold and existing
outputs, old schemas and the upper bounds.

The [consumer resolver](../kif-generics-stage2/README.md) shares this
reader's member lookup and verified digest for the requesting package's
view. It can return a field or pass fields to a generic function in the
same checked module. Without an explicit provider binding, the v1/v2
resolver still requests a rebuild on a v3 interface.
