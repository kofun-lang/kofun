# Checking a generic record member without provider source

Run `task kif-generics-stage2`. This first part of #1275 connects the
qualified-import resolver to the [nominal reader](../kif-generics-nominal-reader/README.md).
The provider can also contain [checked direct returns](../kif-generics-combined/README.md).
The resolver validates the entire interface before answering a field query.

## Example

Run from the repository root. The caller binds `demo.api` to the
PackageId and ModuleId of the anonymous single file with logical source
`provider.kofun`. These example IDs come from the independent
[identity model](../kif-generics-nominal-producer/oracle.mjs) for that
logical name. Supply the expected IDs from the resolved dependency.
Copying identity claims from the input KIF would allow provider substitution.

```sh
set -eu
root=$PWD
work=$(mktemp -d)
cc -std=c11 -O2 -Wall -Wextra -Werror -pedantic -Ibootstrap/stage2 \
  bootstrap/stage2/kif_v1_tool.c bootstrap/stage2/kif_v1.c \
  unicode/kofun_unicode.c bootstrap/stage2/sha256.c -o "$work/tool"
(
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

The physical location of the KIF and the last component of the import
cannot determine these IDs. All three IDs must be nonzero and use 64
lowercase hexadecimal digits. Omitting `--provider` keeps the existing
v1/v2 resolver and its rebuild refusal on v3. Supplying it requires v3.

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

A rejection exits 1. Import and consumer syntax errors, reader refusal
reasons and a result-type mismatch are distinct. Rejections before
replacement preserve any previous answer. The same publication helper
commits v1/v2 and v3 answers through a sibling temporary file.
