# Check a field or generic call without provider source

When only a compiled KIF v3 interface is available, check the consumer's
return type before passing an answer to the next build step. The resolver
can substitute a record's fields and check them against a qualified generic
function in the same interface. It also accepts a primitive parameter
passed to a generic function in a function-only interface. Both forms
accept a local module alias without changing the target identities.

## Build the resolver

Run from the repository root in a POSIX shell. Keep the same shell for
the following steps. With an existing interface, skip the sample setup.

```sh
root=$PWD
work=$(mktemp -d) && cc -std=c11 -O2 -Wall -Wextra -Werror -pedantic -Ibootstrap/stage2 \
  bootstrap/stage2/kif_v1_tool.c bootstrap/stage2/kif_v1.c \
  unicode/kofun_unicode.c bootstrap/stage2/sha256.c -o "$work/tool"
```

## Optional sample

Create a mixed interface in the temporary directory, remove the provider
and prepare the consumer. The consumer passes an `Int` followed by a
`Text`. The function selects the second value, which has the first
explicit type argument, `Text`.

```sh
(
  set -eu
  cd "$work"
  cat >provider.kofun <<'KOFUN'
pub type Pair[T,U] = { left: T, right: U }
pub fn second[A,B](x: B, read y: A) -> A { return y }
KOFUN
  "$root/bin/kofun" check provider.kofun --emit-kif-v3 api.kif
  rm provider.kofun
  cat >consumer.kofun <<'KOFUN'
module demo.consumer
import demo.api as lib
fn project(read item: lib.Pair[Int, Text]) -> Text {
    return lib.second[Text, Int](item.left, item.right)
}
KOFUN
)
```

The sample uses `lib` for both the record and the call. Keep
`dependency=demo.api` in the command even if you rename `lib`.

These IDs are for the sample only. The [identity model](../kif-generics-function-templates/oracle.mjs)
derives the provider IDs from the anonymous logical source `provider.kofun`.

```sh
kif="$work/api.kif"
consumer="$work/consumer.kofun"
answer="$work/answer.hir"
dependency=demo.api
caller=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
package=b55c23bb5cfb86213546679c5218d281f5f75f642ab2d8b8c3f7309ca48e6818
module=f73955c423136a1f7c252fccee51cf8fb184b6d9bbf49bee2c980ffd10b4a552
```

## Check the consumer

With your own inputs, set `kif`, `consumer` and `answer` to file paths
and `dependency` to the imported path. Set `caller` to the consumer's PackageId.
**KIF v3 requires `--provider`** with the expected `package` and `module`
IDs from the resolved dependency. If your build only gives you the KIF,
ask whoever configured that dependency for the expected PackageId and
ModuleId for the imported path. The filename and the IDs inside the KIF
cannot establish this binding. All three IDs are nonzero, 64-digit
lowercase hex strings.

Use the answer **only after exit 0**. This command prints the final
TypeRef as 66 hex digits for both fields and calls. Pass the complete
file for identity, digest and call checks.

```sh
(
  if message=$("$work/tool" resolve "$kif" "$caller" "$dependency" "$consumer" "$answer" \
      --provider "$package" "$module" 2>&1); then
    sed -n 's/.*|type=\([0-9a-f]*\)|type-id=.*/\1/p' "$answer"
  else
    status=$?
    printf '%s + %s -> %s (exit %s) %s\n' "$kif" "$consumer" "$answer" "$status" "$message" >&2
    exit "$status"
  fi
)
```

For the sample, the printed TypeRef for `Text` is
`0148b8247e13d5b248e40bd12656537cb0e378352dcd18d81ce4ae7584677e491b`.

To inspect a call, run `grep -E '^(argument|return)\|' "$answer" >&2`
inside the success branch, just before `sed`. This keeps the TypeRef alone
on stdout. In the sample the return line starts with
`return|slot=1` and its type matches the second argument. Change the return
annotation in `$consumer` to `Int` and repeat the command. It reports
the actual and expected types, preserves the previous file and prints
no TypeRef. Restore `Text` to retry.

On exit 1 the tool reports a rejection on stdout. On exit 2 it prints
usage on stderr. Capture both with the input and output names, since
source diagnostics use the logical name `kif-consumer.kofun`. A previous
answer can still exist after failure. Choose a distinct output per
concurrent invocation. Use a writable directory and leave 23 bytes
in the filename limit for the temporary file suffix.

When v3 gives a rebuild message, retry with `--provider` and the expected
IDs. Omitting the binding selects the v1/v2 reader. The explicit form
requires v3. For a `schema` refusal, check the interface version.
For `provider`, compare the indicated package or module IDs with your
dependency binding. The tool never prints IDs from a rejected envelope.
For `malformed` or `digest`, check the KIF for missing or damaged bytes
and fetch the expected artifact again before retrying.
For `visibility`, check whether the consumer's package can access the
requested declaration.

## Rename a qualified import

With `import demo.api` the qualifier is `api`. With `import demo.api as lib`
the only qualifier is `lib`. Pass the full target path `demo.api` as
`DEPENDENCY_PATH` in both cases. The caller and expected provider IDs stay
the same. To verify the result with the sample above, keep the return
annotation set to `Text` and follow these steps.

1. Run the check with `as lib`. After exit 0, save the result with
   `cp "$answer" "$work/aliased.hir"`.
2. Edit `$consumer` to say `import demo.api`. Change `lib.Pair` to
   `api.Pair` and `lib.second` to `api.second`. Run the same check again.
3. After exit 0, run `cmp "$work/aliased.hir" "$answer"`. It exits 0
   without printing anything when the answers match. A failed check
   leaves the previous answer in place, so skip comparison on failure.

Keep `as` and the alias on the import line. Use a single identifier
accepted by [qualified imports](../import-aliases/README.md). Avoid
`_`, `as`, reserved words and the names of the consumer function and
parameter. Use NFC spelling, for example `Å` (U+00C5) for an A with a
ring. A local alias can be identical to the final path component.
The resolver records the target and its semantic digest in the answer.
The file-local alias binding and source spans belong to module HIR.

## Consumer profile

Write a module line, one direct import and one private function with
a single named `read` parameter. Keep the import qualifier unshadowed.
The body contains a single return. The resolver consumes the whole
source and applies the module tokenizer's limits of 1 MiB per source
and 256 bytes per canonical identifier. Each module or import path
can contain up to 1,024 UTF-8 bytes, including dots. The alias is
separate from this path limit. A KIF generic function name is limited
to 127 bytes.

- Return a field directly, for example `return item.right`. The parameter
  names an imported generic record with one or two ordered arguments
  from `Int`, `Bool`, `Text` and `Unit`. The field type after substitution
  must match the primitive result annotation.
- Alternatively, return one qualified call with one or two explicit
  type arguments and one to eight positional values. For a record,
  each value is an immediate field of that parameter. For a primitive,
  each value is the parameter itself, as in
  `fn pass(read x: Int) -> Int { return api.identity[Int](x) }`.
  Values may repeat. Function type arguments, actuals and results
  must be `Int`, `Bool` or `Text`. Scalars copy. The resolver refuses a
  borrowed `Text` in any `take` slot, even when that slot is discarded.

The resolver checks both views, including unused declarations and bodies,
before selecting the [record](../kif-generics-nominal-reader/README.md)
or [direct-return function](../kif-generics-function-templates/README.md).
Inference, labels, extra imports, per-name aliases, re-exports, ADT cases,
nested calls or consumer types, trait selection and execution remain
outside this profile. Run `task kif-generics-stage2` for the conformance suite.

## Answers

A call produces the following LF-terminated ASCII lines. Omit the
`record-receiver` line for a primitive. Repeat `argument` in value order.
For a field, insert `|ordinal=<index>` after `source=field`. A bare value
uses `source=parameter`.

```text
kofun-kif-generic-call/v1
compiled-interface|package=<provider-id>|module=<module-id>|view=<view>|digest=<semantic-digest>
record-receiver|declaration=<symbol-id>|visibility=<visibility>|binders=<ids>|arguments=<refs>|instance=<constructed-id>
generic-call|declaration=<symbol-id>|visibility=<visibility>|binders=<ids>|arguments=<refs>|instance=<function-instance-id>|template=<template-id>|body=<body-digest>
argument|index=<slot>|source=<parameter-or-field>|mode=<plain-read-or-take>|type=<ref>
return|slot=<selected-value-slot>|type=<ref>|type-id=<id>|layout-inputs=<mask>|cleanup-inputs=<mask>|text=<mask>|taken=<mask>|cleanup=<mask>
```

Index, field ordinal and selected result slot are zero-based. Diagnostics
count arguments from one and include the matching index for a parameter
type or borrowing error. Modes are
`plain`, `read` or `take`. The template and body digest identify the
checked return instruction. The instance ID identifies the function and
ordered type arguments. Switching between two same-typed slots changes
the template and may leave that instance ID unchanged. The decimal masks
use bits 0 through 7 for parameters and bit 8 for the result. Layout and
cleanup inputs come from the open template. The Text, taken and cleanup
masks describe the specialization.

A direct field projection produces three LF-terminated ASCII lines.

```text
kofun-kif-record-member/v1
compiled-interface|package=<provider-id>|module=<module-id>|view=<view>|digest=<semantic-digest>
record-field|declaration=<symbol-id>|visibility=<visibility>|binders=<ids>|arguments=<refs>|instance=<constructed-id>|ordinal=<index>|type=<ref>|type-id=<id>
```

- Select the verified `package-internal` digest only for equal package
  IDs. Every other caller uses the `public` digest. The declaration's
  `public` or `internal` visibility is independent of that choice.
- IDs and digests are lowercase hex. TypeRefs include the tag byte.
  Binder IDs and argument TypeRefs form comma-separated lists in binder
  order. The record instance ID identifies the applied receiver.
  Field ordinals follow declaration order.
- Paths, qualifier spellings, local names and offsets do not participate
  in the answer. A changed internal view preserves the public answer
  when its public facts are unchanged.

Shared import and syntax errors use `KIF-v3-import` and `KIF-v3-consumer`.
A type mismatch identifies the field, argument or call and the two types.
For a constructed field only the type identity is available. Check the
requested name and its visibility on `not-found`. For a field lookup
reporting `argument`, check the number of record type arguments.
Rejections before replacement preserve any previous answer.
The same publication helper commits v1/v2 and v3 answers through a sibling
temporary file.
