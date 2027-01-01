# Direct-return function templates in KIF v3

Run `task kif-generics-function-templates`. The KIF integration gate also
checks the [nominal profile](../kif-generics-nominal-reader/README.md)
and compatibility with earlier schemas. The
[envelope codec](../../../../spec/kif-generics-v1/README.md) handles
framing and digests independently of the compiler. This profile defines
the meaning of one kind of typed body inside that envelope.

## Provider

```sh
printf '%s\n' 'pub fn identity[T](x: T) -> T { return x }' > provider.kofun
bin/kofun check provider.kofun --emit-kif-v3 provider.kif
```

The provider checks the whole file before publication, including unused,
internal and private functions. A [combined provider](../kif-generics-combined/README.md)
can also declare generic records and ADTs. A function uses the checked generic
signature and a single `return parameter` with an optional trailing
semicolon. There is no entrypoint requirement. The header and body pass
resolve the type and value bindings before ordinary specialization would
remove an unused function. Private and unmarked declarations are omitted
after checking.

A provider has at most 65,536 source bytes, 8,192 tokens of at most 127
bytes each, 128 functions, 256 type binders and 512 value parameters.
Each function has one or two ordered type binders and one to eight value
parameters. Every binder occurs in the signature. A type is a binder
reference or a primitive `Int`, `Bool` or `Text`. The profile admits no
bounds, dictionary, host operation or published instance. An unsupported
declaration or body prevents publication of the entire interface.

## Record and identity rules

All integers are unsigned and big endian. IDs occupy 32 bytes. Hashes use
the domain and length framing of RFC-0017/A01. A TypeRef occupies 33
bytes, with tag 1 for a primitive and tag 2 for a type parameter, followed
by its ID. Slots and ordinals start at zero.

- A function ID uses the resolved provider module, value namespace
  (tag 0), kind `function` and canonical name. A `0x0101` binder ID
  depends on its owner, type kind and ordinal. Parameter spellings, source
  positions and physical file paths do not enter the interface.
- A `0x0104` declaration carries the function ID, visibility, ordered
  binders, parameter and result TypeRefs and one access byte per
  parameter. Access 1 is plain, 2 is `read`, and 3 is `take`. Effects
  are zero and bounds empty. Availability is 1 for public and 2 for
  package-only declarations.
- Each declaration owns exactly one `0x0109` body in the same view. Its
  typed Core consists of version `01`, return-parameter opcode `01`,
  value slot `u16`, access `u8` and the open result TypeRef. The access
  must match the selected parameter. Both the parameter type and the
  Core result must equal the declared result **before substitution**.
  For example, returning `y` in `pick[A,B](x: B, y: A) -> A` selects
  value slot 1 and binder 0, even for `pick[Int,Int]`.
- The binder map pairs every declared binder in order with its ordinal.
  The three `u16` input masks use bits 0 through 7 for parameters and
  bit 8 for the result. The layout mask marks binder-dependent positions,
  the effect mask is zero, and the cleanup mask marks every binder or
  `Text` position whose access and lifetime must be considered.

The body digest uses `kofun.digest.generic-body/v3`. Concatenate the
entire declaration payload (including its ID) with the body fields from
the `u32` Core length through the cleanup mask. This excludes the
template ID, repeated owner and trailing digest. The template ID uses
`kofun.id.generic-body/v3` on the function ID followed by the body
digest. Editing the selected value slot therefore changes the template
and interface even when both parameter types and modes agree.

## Source-free query

To check a qualified call written in a consumer, use the
[consumer resolver](../kif-generics-stage2/README.md). It derives the
actual types from the parameter or its fields before specialization.

`bootstrap/stage2/kif_function.h` exposes `kofun_kif_function_lookup`.
The caller supplies the trusted provider package and module IDs, caller
package ID, declaration spelling and a batch of calls to one declaration.
Each call supplies ordered closed type arguments, actual value types and
a mask of borrowed values. Every supplied TypeRef must be a supported canonical
primitive. The reader verifies the complete public and internal sections,
including unused templates, before checking visibility and actuals.
It derives function IDs for the lexer's reserved words to reject these
names even in the unqueried view. Other unqueried spellings cannot be
recovered from symbol IDs alone.

A batch admits 512 calls with at most eight distinct instances. A fresh
batch starts a separate instantiation context. The instance ID uses
`kofun.function-instantiation/v1` on the function ID, `u16` type arity,
the ordered closed TypeRefs, the `u16` byte length of the profile and the
UTF-8 bytes of `kofun.generics-execution/v1`. The answer retains the
provider's declaration, binder and template IDs and body digest alongside
this instance ID.

The result slot chooses the value to return. Closed parameter and result
types determine the Text mask. Scalar arguments copy. A borrowed Text
cannot satisfy a `take`. A taken Text returned directly transfers to the
result, and other taken Text parameters require cleanup in reverse
parameter order. The reader describes this plan without executing a call.
It leaves the entire answer array unchanged on failure.

The test driver removes provider files before lookup and commits its own
answer encoding only after success. It compares complete answers at O0
and O2, including repeated queries and a failure in the last call of a
batch. Mutations recompute envelope digests and, where appropriate,
template identities. Two changed implementations demonstrate that the
gate observes a missing open-type check and a missing binder-slot check.
This profile does not enable facade imports, callable labels, general
module resolution, dictionary lowering or runtime execution.

## Isolating reader checks

The count tests use 129 unary functions to cross only the function
limit. With at most two binders per function, a 257th binder cannot be
used by 128 functions. The extra binder must hit the limit before the
orphan check. A smaller file exercises the orphan check separately.
The largest function-only fixture has 128 functions, 256 binders and 512 values.

Record cost includes both sections. Padding a signature to the exact
1 MiB charge reaches the trailing-byte check (`malformed`). Adding one
wire byte increases the charge by two and must produce `limit`. Edits to
counts preserve the following bytes. These deliberately inconsistent
frames have fresh envelope digests but may have stale body digests, so
a later digest failure does not count as the expected refusal.

The slot just beyond the last parameter sits at the result type in the
wire signature. Its mode position coincides with the first effects byte.
Matching those bytes and omitting the result mask bits prevents the
other comparisons from hiding a missing slot check. Duplicate bodies
are tested in both ID orders so that neither first nor last wins.
