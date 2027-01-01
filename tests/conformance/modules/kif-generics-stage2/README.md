# Checking a generic record member without provider source

When the provider source is unavailable, check a consumer's return type
against the compiled KIF v3 interface. The resolver substitutes the record's
type arguments and writes the checked field type and its identities for the
next build step.

## Use an existing interface

For `import demo.api`, put the consumer and `api.kif` beside the tool
built [below](#reproduce-from-source). Set `caller` to the consumer's PackageId.
**KIF v3 requires `--provider`** with the expected `package` and `module`
IDs from the resolved dependency. All three IDs are nonzero, 64-digit
lowercase hex strings. The physical path and the KIF's own identity claims
cannot establish which provider the consumer requested.

Use the answer **only after exit 0**. This example prints the substituted
`type` as a hex TypeRef. Pass the whole file for identity and digest checks.

```sh
(
  consumer=consumer.kofun
  answer=answer.hir
  if message=$(./tool resolve api.kif "$caller" demo.api "$consumer" "$answer" \
      --provider "$package" "$module" 2>&1); then
    sed -n 's/^record-field|.*|type=\([0-9a-f]*\)|type-id=.*/\1/p' "$answer"
  else
    status=$?
    printf '%s -> %s (exit %s) %s\n' "$consumer" "$answer" "$status" "$message" >&2
    exit "$status"
  fi
)
```

On exit 1 the tool reports a rejection on stdout. On exit 2 it prints
usage on stderr. Capture both with the input and output names, since
source diagnostics use the logical name `kif-consumer.kofun`. A previous
answer can still exist after failure. Choose a distinct output per
concurrent invocation. Use a writable directory and leave 23 bytes
in the filename limit for the temporary file suffix.

Without `--provider`, `resolve` reads v1/v2 and reports a rebuild request
on v3. If you already have a v3 file, supply the expected IDs. The explicit
form requires v3. For a `schema` refusal, check the interface version.
For `provider`, check both expected IDs against your dependency binding.
For `visibility`, check whether the consumer's package can access the
requested declaration.

## Reproduce from source

Run from the repository root. The caller binds `demo.api` to the
PackageId and ModuleId of the anonymous single file with logical source
`provider.kofun`. These example IDs come from the independent
[identity model](../kif-generics-nominal-producer/oracle.mjs) for that
logical name. The example stops on failure before printing the answer.
After a successful run, the tool and sample files are in `$work`.

```sh
work=$(mktemp -d) && (
  set -eu
  root=$PWD
  cc -std=c11 -O2 -Wall -Wextra -Werror -pedantic -Ibootstrap/stage2 \
    bootstrap/stage2/kif_v1_tool.c bootstrap/stage2/kif_v1.c \
    unicode/kofun_unicode.c bootstrap/stage2/sha256.c -o "$work/tool"
  cd "$work"
  cat >provider.kofun <<'KOFUN'
pub type Box[T] = { value: T }
pub fn identity[T](x: T) -> T { return x }
KOFUN
  "$root/bin/kofun" check provider.kofun --emit-kif-v3 api.kif
  rm provider.kofun
  cat >consumer.kofun <<'KOFUN'
module demo.consumer
import demo.api
fn project(read item: api.Box[Int]) -> Int { return item.value }
KOFUN
  caller=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  package=b55c23bb5cfb86213546679c5218d281f5f75f642ab2d8b8c3f7309ca48e6818
  module=f73955c423136a1f7c252fccee51cf8fb184b6d9bbf49bee2c980ffd10b4a552
  ./tool resolve api.kif "$caller" demo.api consumer.kofun answer \
    --provider "$package" "$module"
  cat answer
)
```

Run `task kif-generics-stage2` to exercise this first part of #1275.
The [nominal reader](../kif-generics-nominal-reader/README.md) validates
both views, including any [function templates](../kif-generics-combined/README.md),
before answering a field query.

## Consumer

The source consists of a module line, one direct import line and one
private function as above. Match the import path against the supplied
dependency, its final component against the type qualifier and the
single read parameter against the returned field's receiver. The function
has one or two ordered type arguments on the record and a primitive result.
Each concrete type must be `Int`, `Bool`, `Text` or `Unit`. Check the complete
substituted field TypeRef against the result annotation. The source and
token limits of the module tokenizer apply, including 1 MiB of source
and 256 bytes per identifier. Check canonical Unicode identifiers.

Aliasing, re-exports, multiple imports, additional declarations, ADT
projections, nested consumer types, calls and trait selection remain
outside this profile. The provider can have other validated records.
A call to the function in the example would require a later profile.

## Answer

One successful projection produces three LF-terminated ASCII lines.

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
  order. The instance ID identifies the applied receiver. The field
  ordinal is zero-based decimal in declaration order.
- Paths, qualifier spellings, local names and offsets do not participate
  in the answer. A changed internal view preserves the public answer
  when its public facts are unchanged.

A type mismatch names the field, actual type and return annotation.
For a constructed field only the type identity is available. Check both
the record and field names on `not-found`, and the number of type arguments
on `argument`. Rejections before replacement preserve any previous answer.
The same publication helper commits v1/v2 and v3 answers through a sibling
temporary file.
