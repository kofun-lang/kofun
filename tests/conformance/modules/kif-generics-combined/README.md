# Using a generic field in a function call

Run `task kif-generics-combined`. The `stage2-kif-producer` integration gate
runs this check alongside the single-profile gates using the same production
producer, readers and changed-reader controls.

```sh
work=$(mktemp -d)
cat > "$work/provider.kofun" <<'KOFUN'
pub type Box[T] = { value: T }
internal type Choice[T] = | Empty | Wrap(item: Box[T])
pub fn identity[T](x: T) -> T { return x }
KOFUN
bin/kofun check "$work/provider.kofun" --emit-kif-v3 "$work/provider.kif"
```

The provider checks one logical module. The [nominal](../kif-generics-nominal-producer/README.md)
and [function](../kif-generics-function-templates/README.md) profiles keep their
existing declaration bounds. All declarations share the 65,536-byte source
limit, the 1 MiB row budget and one value namespace for constructors and
functions. Private declarations participate in checking before omission.
A type and a function may share a name. Function signatures still use
parameters and primitive types. The v3 schema and the v1/v2 paths are unchanged.

After removing the source, [the check](check.mjs) requests `Box[T].value`
for Int, Bool and Text. It passes the returned TypeRef into the type and
value arguments of `identity[T]` and compares both complete answers with
independent expectations. It repeats the queries from inside and outside
the package at O0 and O2.

Both lookups validate every declaration in both views before returning.
The tests recompute the digests of invalid documents, including a broken
field reference and a return slot with the wrong open type. They require
unchanged prior output and no new output on failure. Readers with one
check removed demonstrate that a lookup can otherwise miss a defect in
the other kind of declaration.
