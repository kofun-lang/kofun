# Production trait HIR

Run `task traits-production-hir` to compare both Stage 2 sources with the
standalone frontend. For an individual file, use the production seed.

```sh
work=$(mktemp -d)
cc -std=c11 -O0 bootstrap/stage2/compiler.c -o "$work/seed"
"$work/seed" --emit-trait-hir tests/conformance/trait-dictionary-c11/equal_int.kofun \
    "$work/equal.hir" unit.kofun
cat "$work/equal.hir"
```

The last argument is a canonical, relative UTF-8 logical source path. Moving
the input on disk has no effect. The ordinary compile entry performs the same
checks with `unit.kofun`. The library examples here lack an executable main
and stop at E2S244 with exit class 3 before publishing C, program IR or tokens.
A malformed program reports its own diagnostic first. See the
[Stage 2 execution tests](../trait-dictionary-stage2/README.md) for programs
with a concrete entrypoint and supported dictionary layouts.

## Bounded language

A trait has one type parameter and one or two directly declared methods.
An implementation supplies concrete trait and receiver types and exactly
one definition of each method. Implementations can list them in any order.
Type aliases resolve transitively before checking signatures, overlap and
the orphan rule. As in the standalone fixtures, `foreign` denotes a second
package in this single source file. The trait or the outer receiver must
belong to the local package.

A function can have one direct bound such as `[T: Equal[T]]`. Its dictionary
parameter supplies the slots used by `Equal.equal(x, y)`. A concrete call
such as `same[Int](x, y)` must select an implementation matching both the
argument and the receiver. Rejected candidates appear in ImplementationId
order with a reason for each. Functions can return parameters, Int, Bool or Text
literals and nested bounded calls. Primitive signature types are Int,
Bool, Unit and Text. An explicit `read` on a value parameter keeps its
borrowed mode. A colon immediately after `read` makes it a parameter name.

The limits are 1 MiB of source, 8,192 tokens, 127 bytes per token, 64 traits,
64 nominal type declarations, 128 function declarations, 128 implementations,
128 methods per declaration category and 512 value parameters across the
source. Each invocation has at most four arguments. Nesting admits 16 calls.
The scanner counts trailing commas. More restrictive syntax can reject a
source before a declaration count is reached.

## Method purity

[RFC-0020](../../../rfcs/0020-callable-purity-requirements.md) permits
a requirement on a single method.

```kofun
trait Same[T] {
    pure fn same(read left: T, read right: T) -> Int
}

impl Same[Int] for Int {
    fn same(read left: Int, read right: Int) -> Int { return right }
}
```

The checker matches each implementation method to the declaration in its
own trait, even when another trait uses the same name. A method with no
`pure` requirement can perform I/O. To check the requirement, method
bodies can also call concrete helpers and use `print` on Int, Bool or
Text. Direct calls may precede a return, and a Unit body may end after
a call. These bodies pass through the frontend and stop before C with
E2S244. A method returning a parameter or literal can execute through
the ordinary dictionary backend.

The checker resolves calls before computing the same least fixed point
as the function boundary. A source function named `print` shadows the
host operation. A bounded call charges only its selected dictionary at
the creation site. The first violating method in implementation order
gets E2S220. Its diagnostic identifies the entire method, the related
`pure` token and either the direct I/O operation or the first call that
reaches it. The [examples](purity.mjs) include cycles, argument order
and two implementations of the same trait. The effect check is internal
to this compilation and leaves the public trait projection at v1.

## Reading the document

`kofun-trait-hir/v1` starts an LF-terminated UTF-8 record stream. Fields are
separated by `|`. Lists use commas, absent binders and empty lists use empty
fields, and byte ranges are half open. The `type` row reports the canonical
target's package after alias resolution. The type parameter index and slots
start at zero.

```text
type|name|package|canonical-name|type-ref
trait|id|name|package|type-parameter|slot-count|start|end
type-parameter|id|owner|name|index|start|end
method|id|trait|name|slot|parameter-refs|result-ref|start|end
dictionary-descriptor|id|trait|abi1|method-ids
function|id|name|type-parameter|parameter-refs|result-ref|start|end
bound|owner|type-parameter|trait|argument-ref|start|end
dictionary-parameter|id|owner|index|descriptor|type-parameter|trait
implementation|id|trait|argument-ref|receiver-ref|written-members|start|end
dictionary|id|descriptor|implementation|trait|receiver-ref|slot-count
dictionary-entry|dictionary|slot|method|member|parameter-refs|result-ref|start|end
method-call|caller|method|type-parameter|dictionary-parameter|slot|arity|result-ref|start|end
call|caller|callee|argument-ref|arity|result-ref|implementation|dictionary|dictionary-parameter|start|end
```

The order of the trait's declarations fixes the descriptor and entry order.
Calls are recorded inside out. Identity inputs exclude physical paths, spans
and discovery counters. [ids.mjs](ids.mjs) computes the binary identity frames
independently, including each TypeRef tag, package and declaration ID. The
[projection check](projection.mjs) verifies the full production rows before
comparing semantic tuples. Only the legacy comparison removes its `/decl=N`
suffix. This HIR is a compiler projection with no exported dictionary ABI or
runtime lookup.

[Negative cases](malformed.mjs) mark offending and related byte spans in
the source. The [driver](api-driver.c) checks the structured diagnostics of
the same API used by the typed sidecar. It checks the full diagnostic and
the bounded event fallback, including a multibyte character crossing the
159-byte text limit. The gate also checks output
preservation, [RFC-0005](../../../rfcs/0005-trait-member-scope-closure.md)
member closure and the compile boundary.
