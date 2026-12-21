# Scoped-capture analysis contract v1

Status: normative implementation input for issues #1220–#1225. The accepted
language semantics remain those of `scoped-parallelism-v1.md`; this document
freezes analysis and tooling representation only.

Issue: [#1219](https://github.com/kofun-lang/kofun/issues/1219)

## 1. Boundary

The analysis schema is `kofun-scope-hir/v2` under the one closed profile
`kofun.stage2-analysis/scoped-captures/v1`. It represents scoped-parallel
identities, checked places, explicit unknowns, and derived task captures.

This is **not** `kofun.selfhost-hir/v2`. It neither revises the frozen
`kofun.selfhost-hir/v1` profile nor claims that the self-host frontend or C11
backend consumes these records. The schema and reference model do not parse
source, decide capture conflicts, start a task, lower a backend operation or
publish a release capability. The analysis-only production interfaces in
§§11–13 separately derive the documented records from source. The separate
[executable integer profile](../../bootstrap/stage2/README.md#scoped-integer-programs)
has its own runtime and backend checks outside #1220–#1225.

The executable model takes already resolved synthetic observations. It is a
pure reference for identity, normalization, merging, ordering, KSE2 capture
frames, and typed-sidecar projection. Its success is not evidence that a
production compiler or codec implements the contract.

## 2. Canonical scope-HIR document

A document is canonical UTF-8 JSON with no BOM. Object keys use ascending byte
order, arrays use the semantic order below, there is no insignificant
whitespace, and the document ends in one newline. The schema file is
`scoped-captures-v1/kofun.scope-hir.v2.schema.json`.

The root has exactly these fields:

| Field | Meaning |
| --- | --- |
| `schema` | exactly `kofun-scope-hir/v2` |
| `profile` | exactly `kofun.stage2-analysis/scoped-captures/v1` |
| `file_id` | the resolved 32-byte FileId, rendered as 64 lowercase hex digits |
| `root_scope_id` | the resolved enclosing ScopeId; this is the one permitted parent link not represented by a `par` record |
| `limits` | every fixed integer in §9, with no extra or omitted field |
| `records` | the closed record sequence in §3 |

Every identity is a nonzero 32-byte value rendered as 64 lowercase hex digits.
Every integer other than a constant slice bound is a JSON integer. A
`lexical_index`, field `ordinal`, and span endpoint is in `0..4294967295`.
A span is `{ "start": u32, "end": u32 }` and is non-empty and half-open:
`start < end`.

Display metadata has exactly this shape:

```json
{"disclosure":"visible","text":"items"}
```

or:

```json
{"disclosure":"hidden","text":null}
```

Visible text is non-empty NFC UTF-8, contains no C0/DEL control character, and
is at most 128 UTF-8 bytes. A name that is not accessible to the observer must
use the hidden form; retaining its text beside `hidden` is invalid. Display
metadata is never an identity, equality, merge, or ordering input and is not
carried by the KSE2 or typed-sidecar capture projection.

## 3. Records and link closure

Every record has exactly the fields in this table. `id` is derived by §4 and
is never supplied by spelling or allocation address.

| Record | Exact fields | Meaning and links |
| --- | --- | --- |
| `par` | `record`, `id`, `node_id`, `scope_id`, `parent_scope_id`, `scope_token_binding_id`, `lexical_index`, `display` | One lexical `par`. `parent_scope_id` is `root_scope_id` or an earlier `par.scope_id`. The token is a resolved BindingId. |
| `task` | `record`, `id`, `par_id`, `spawn_node_id`, `lambda_node_id`, `handle_binding_id`, `lexical_index`, `display` | One direct lexical spawn. `par_id` names a record in this document. The handle is a resolved BindingId. |
| `join` | `record`, `id`, `task_id`, `join_kind`, `node_id` | Exactly one per task. `join_kind` is `explicit` with a resolved NodeId, or `scope-exit` with JSON `null`. |
| `place` | `record`, `id`, `base_binding_id`, `projections`, `canonical_bytes`, `display` | One unique known place. The base is a resolved BindingId. Projection fields are below; `canonical_bytes` is lowercase hex for §5. |
| `unknown` | `record`, `id`, `task_id`, `witness_node_id`, `reason`, `canonical_bytes` | One explicit unavailable place. Both links are resolved and the task is in this document. |
| `capture` | `record`, `id`, `task_id`, `target_kind`, `target_id`, `mode`, `origins` | One normalized task/target pair. The target names a matching `place` or same-task `unknown`. `origins` are unique source-ordered `{node_id, span}` records. |

The field `record` is exactly the row name. Record IDs are globally unique.
Par ScopeIds are unique and none equals `root_scope_id`. Each task has exactly
one join. A capture cannot name a record of the wrong kind, an absent record,
or an unknown owned by another task. The base BindingId, owner TypeId, bound
NodeId, lifecycle NodeIds, and origin NodeIds are upstream resolved identities;
zero or display spelling is not a substitute.

The known projection vocabulary is closed:

```json
{"kind":"field","owner_type_id":"HEX64","ordinal":0,
 "display":{"disclosure":"visible","text":"field"}}
```

```json
{"kind":"slice","lower":BOUND,"upper":BOUND}
```

A field's semantic identity is its resolved owner TypeId plus declaration
ordinal. Renaming the type, field, base binding, scope token, or task handle
does not alter place equality. A slice bound is exactly one of:

```json
{"kind":"constant","value":"-12"}
{"kind":"node","node_id":"HEX64"}
```

Constant i64 values use canonical decimal text so all signed 64-bit values are
representable without depending on a JSON number implementation. `0` is the
only zero form; a leading zero or `+` is invalid; the inclusive range is
`-9223372036854775808..9223372036854775807`. A dynamic bound uses the resolved
expression NodeId, never its source spelling. When both bounds are constants,
`lower > upper` is malformed and must be refused. `lower == upper` is the valid
empty half-open slice required by the accepted scoped-parallelism semantics.

## 4. Stable identity preimages

Every new ID uses SHA-256 over the #303 frame:

```text
"KOFUN\0" || domain_length:u16be || domain:utf8 ||
payload_length:u32be || payload
```

IDs inside payloads are the 32 raw bytes, not their hex rendering. Integers are
unsigned big-endian. Tags are one byte. The preimages are:

| ID | Domain | Payload |
| --- | --- | --- |
| ParId | `kofun.scope-hir.par/v2` | `FileId || ScopeId || par NodeId` |
| TaskId | `kofun.scope-hir.task/v2` | `ParId || lexical_index:u32be || spawn NodeId || lambda NodeId || handle BindingId` |
| JoinId | `kofun.scope-hir.join/v2` | `TaskId || join-kind:u8 || explicit NodeId?`; join kind is 1 explicit, 2 scope-exit, and the NodeId is present only for explicit |
| PlaceId | `kofun.scope-hir.place/v2` | the complete canonical place bytes in §5 |
| UnknownId | `kofun.scope-hir.unknown/v2` | `TaskId || reason:u8 || witness NodeId` |
| CaptureId | `kofun.scope-hir.capture/v2` | `TaskId || target-kind:u8 || target ID`; target kind is 1 place, 2 unknown |

Capture mode and origins are deliberately absent from CaptureId: a later
checked use may strengthen `read` to `edit` or `take` without inventing a
second semantic capture. Displays are absent from every preimage.

The reference fixture freezes exact golden IDs for all six domains. The gate
mutates every produced ID and requires the validator to reject the mismatched
preimage.

## 5. Place and unknown bytes

A known place has this exact byte string:

```text
0x4b 0x50 0x4c 0x00 0x02        # "KPL\0", format 2
base BindingId:32
projection_count:u8
projection*

field projection := 0x01 || owner TypeId:32 || declaration_ordinal:u32be
slice projection := 0x02 || lower-bound || upper-bound
constant bound   := 0x01 || signed_i64_twos_complement_be
node bound       := 0x02 || NodeId:32
```

The projection count is `0..8`. The base and ordered projection bytes are the
entire equality key. Field display text and source spelling never enter it.

An explicit unknown has:

```text
0x4b 0x55 0x4e 0x00 0x02        # "KUN\0", format 2
TaskId:32 || reason:u8 || witness NodeId:32
```

The reason vocabulary and tags are closed:

| Tag | JSON reason | Meaning |
| ---: | --- | --- |
| 1 | `unresolved-call` | the checked call target or summary is unavailable |
| 2 | `projection-depth-exceeded` | a candidate place has more than eight projections |
| 3 | `unnameable-place` | the checked expression cannot be represented as a base plus projections |

Depth nine is never truncated to depth eight. The observation model converts
depth `9..64` into reason 2 using the originating NodeId. A serialized `place`
with nine projections is invalid. Candidate depth above 64 is a bounded-input
failure, not another unknown.

## 6. Merge and canonical record order

Modes form the finite order:

```text
read < edit < take
```

Within one TaskId, observations with the same target identity produce one
CaptureId. Their mode is the maximum above and their origins have unique
NodeIds and are ordered by `(span.start, span.end, NodeId raw bytes)`. Repeating
one NodeId with another span is invalid because a resolved NodeId commits one
source span. Unknowns have an occurrence identity, so only the same reason at
the same witness NodeId is an exact duplicate. Displays do not participate.
When several displays describe one PlaceId, the display attached to the
earliest origin is retained only for the internal HIR record. If the earliest
origin ties exactly, its display metadata must also be identical; conflicting
metadata is invalid rather than resolved by input array order.

An unknown is one unavailable source occurrence: its capture has exactly one
origin and that origin's NodeId is the unknown's `witness_node_id`. A different
origin or a second origin is invalid rather than a merge. Known-place captures
may retain up to the general origin limit below.

The record phases and order are exact:

1. `par`, by dense global `lexical_index` starting at zero;
2. `task`, by parent par order then a dense per-par `lexical_index`;
3. `join`, exactly the corresponding task order;
4. `place`, by unsigned lexicographic canonical-place bytes;
5. `unknown`, by unsigned lexicographic canonical-unknown bytes;
6. `capture`, by task order, then unsigned target canonical bytes, then mode
   order `read`, `edit`, `take`.

An input observation container may arrive in another array order. The pure
model normalizes it. A serialized scope-HIR, KSE2 section, or typed-sidecar
capture array in another order is invalid rather than silently resorted by a
consumer.

## 7. KSE2 capture section

KSE2 has media identity `kofun-stage2-semantic-events/v2`. It retains the KSE
frame grammar, wire-type numbers, digest construction, and v1 event definitions
in `bootstrap/stage2/semantic-events-v1.md`; the header is `KSE\0`, major 2,
minor 0. It has its own larger, fixed bounds below. This does not alter or make
a v1 reader accept v2.

In a complete v2 transaction the capture section occurs after source, node,
and identity events, and before reference, fact, diagnostic, and end events.
Within the section the six record phases above are preserved. The contract
schema models this section as structured JSON and freezes the concatenated
event frames in `capture_frames_hex`; it does not pretend the section alone is
a complete KSE transaction. #1224 owns the full encoder, decoder, digest,
replay, cancellation, and atomic-publication implementation.

Each frame still is:

```text
kind:u8 flags:0 field_count:u16be payload_bytes:u32be
field := tag:u8 wire:u8 reserved:0:u16be length:u32be payload
```

Fields occur once in ascending tag order. The new field table is:

| Logical event | Kind | Tag | Field | Wire |
| --- | ---: | ---: | --- | --- |
| par | 8 | 1 | ParId | id |
|  |  | 2 | par NodeId | id |
|  |  | 3 | ScopeId | id |
|  |  | 4 | parent ScopeId | id |
|  |  | 5 | scope-token BindingId | id |
|  |  | 6 | lexical index | u32 |
| task | 9 | 1 | TaskId | id |
|  |  | 2 | ParId | id |
|  |  | 3 | spawn NodeId | id |
|  |  | 4 | lambda NodeId | id |
|  |  | 5 | handle BindingId | id |
|  |  | 6 | lexical index | u32 |
| join | 10 | 1 | JoinId | id |
|  |  | 2 | TaskId | id |
|  |  | 3 | join kind: 1 explicit, 2 scope-exit | u8 |
|  |  | 4 | explicit join NodeId; absent at scope exit | id |
| place | 11 | 1 | PlaceId | id |
|  |  | 2 | base BindingId | id |
|  |  | 3 | §5 canonical place bytes | bytes |
| unknown | 12 | 1 | UnknownId | id |
|  |  | 2 | TaskId | id |
|  |  | 3 | witness NodeId | id |
|  |  | 4 | closed reason tag | u8 |
|  |  | 5 | §5 canonical unknown bytes | bytes |
| capture | 13 | 1 | CaptureId | id |
|  |  | 2 | TaskId | id |
|  |  | 3 | target kind: 1 place, 2 unknown | u8 |
|  |  | 4 | target ID | id |
|  |  | 5 | mode: 1 read, 2 edit, 3 take | u8 |
|  |  | 6 | origin NodeIds in source order | id-list |

The logical place event exposes decoded projections matching tag 3; a decoder
must reject a mismatch rather than trust one view. Displays never enter a
frame. Origin spans are obtained by joining the NodeIds to the already
committed node phase rather than duplicating presentation text.

The pure projection validator is invoked as
`validateKse2CaptureSection(section, matchingScopeHir)`. The matching scope-HIR
argument is mandatory: it closes every ID preimage, link, projection, unknown
witness, phase, and canonical-order relationship. Schema-only validation is
structural evidence, not semantic KSE2 validation. #1224's full-stream decoder
must establish the same relationships from decoded transaction state rather
than invoking this analysis-only helper without a scope-HIR document.

## 8. Typed-sidecar v2 projection

`spec/typed-sidecar/kofun.typed-sidecar.v2.schema.json` defines
`kofun.typed-sidecar/v2`. All common root properties reference their frozen v1
schema definitions. V2 changes exactly these root facts:

- `schema` is `kofun.typed-sidecar/v2`;
- `limits.profile` is `default-v2`;
- `capture_profile` is the analysis profile named above; and
- required `captures[]` contains at most 4,096 structured capture records.

A capture has exactly `id`, `task_id`, `mode`, `origin_node_ids`, and `target`.
The IDs and mode match the scope-HIR/KSE2 records. Origins are unique and keep
source order. In a complete projected transaction each origin must name an
already committed node; #1224's full validator must close that relationship
before publication. The sidecar root `file.file_id` must equal the scope-HIR
`file_id`; a projector must reject captures from another file. Every identity
introduced below `captures[]` is nonzero; the frozen v1 zero sentinel is not a
valid capture, task, target, owner, bound, witness, or origin identity.

A known target is:

```json
{
  "kind": "place",
  "place": {
    "id": "PLACE_ID",
    "base_binding_id": "BINDING_ID",
    "projections": [
      {"kind":"field","owner_type_id":"TYPE_ID","ordinal":1},
      {"kind":"slice","lower":{"kind":"constant","value":"0"},
       "upper":{"kind":"node","node_id":"NODE_ID"}}
    ],
    "canonical_bytes": "..."
  }
}
```

An unavailable target is:

```json
{
  "kind": "unknown",
  "unknown": {
    "id": "UNKNOWN_ID",
    "reason": "unresolved-call",
    "witness_node_id": "NODE_ID",
    "canonical_bytes": "..."
  }
}
```

There is no display/name/label/text field anywhere below `captures[]`.
Inaccessible names therefore cannot be repaired by redaction after encoding;
the schema and model refuse their presence at the boundary. The whole sidecar
remains `authoritative: false` and cannot be compiler, KIF, cache, package, or
linker input.

## 9. Fixed profile limits

| Limit field | Value | Applies to |
| --- | ---: | --- |
| `document_bytes` | 16,777,216 | canonical scope-HIR bytes and model input bytes |
| `pars` | 64 | par records per document |
| `tasks` | 64 | total task records per document |
| `capture_observations_per_task` | 256 | retained external observations before merging, from synthetic inputs or §13 checked source |
| `captures_per_task` | 64 | normalized captures |
| `origins_per_capture` | 256 | merged source origins |
| `projection_depth` | 8 | known place projections |
| `candidate_projection_depth` | 64 | bounded over-depth observation before refusal |
| `records` | 8,384 | all scope-HIR records |
| `display_bytes` | 128 | one visible display string |

KSE2 fixes a distinct profile so the required 64 tasks times 64 captures fit
without weakening or truncation:

| KSE2 limit field | Value |
| --- | ---: |
| `events` | 16,384 total transaction events |
| `capture_events` | 8,384 events in this section |
| `event_bytes` | 16,777,216 framed payload bytes |
| `field_bytes` | 16,384 bytes in one field |
| `relations` | 256 IDs in one capture origin list |

The 8,384 record/event bound is derived from 64 pars, 64 tasks, 64 joins,
4,096 distinct targets, and 4,096 captures. Thus the full 64-by-64 capture
cardinality fits without relying on target sharing. The 16 MiB HIR byte bound
also admits that full-cardinality normalized unknown-target document.

The KSE1 limits remain 4,096 events, 4 MiB, 4,096 bytes, and 64 relations;
none is widened in place. A full KSE2 transaction that exceeds its own limits
is a bounded tooling failure and may not truncate captures or weaken compiler
analysis. The typed-sidecar v2 storage bound is 16 MiB, depth 128, and 4,096
capture records.

## 10. Executable gate and frozen v1 boundary

Run:

```sh
task concurrency-capture-contract
```

The gate validates canonical and mutated instances against all three schemas,
recomputes the canonical fixture twice,
checks hard-coded ID/place/KSE byte goldens, exercises strongest-mode merging,
and applies mutations to every record field plus IDs, links, phases, order,
integer/text bounds, privacy, reasons, and limits. It also checks
`v1.sha256`, which freezes the existing selfhost-HIR v1 contract and 46-row
profile, KSE v1 contract/header, typed-sidecar v1 schema, and its canonical
examples. The profile has exactly 46 data rows (47 lines with its header).

The compatibility gates remain independent and must also pass:

```sh
task scoped-parallelism
sh bootstrap/selfhost/check-profile.sh
sh spec/typed-sidecar/check.sh
```

No v1 file is extended in place. A v1 reader refuses the new schema names, and
the new contract does not change the bytes emitted for any v1 input. The
[typed-sidecar compatibility route](../tooling/typed-sidecar.md#compatibility-and-privacy)
distinguishes values an existing schema already admits from changes that need
a successor-owned definition or a DD-028 amendment.

## 11. Production identity prefix (#1220)

The canonical Stage 2 pair exposes an analysis-only entry:

```sh
kofun-stage2 --emit-scope-hir-v2 INPUT.kofun OUTPUT.json LOGICAL-PATH
```

It emits this closed v2 document with only the par, task and join phases. The
scope resolver has an explicit file-enclosing scope, resolves each par token
as a binding of its block, and retains the ordinary lexical scopes and binding
visibility rules. The root identifies that file scope. A par identifies its
resolved block and projects its parent to the file root; nested par remains a
v1 refusal. Handle shadows resolve independently. A named join resolves to
that exact spawn handle and may occur at most once. A standalone spawn gets a
compiler-owned binding with empty spelling, unavailable type/ownership and a
declaration span covering the spawn; no user identifier can resolve to it.
Immediate `scope.spawn(fn() => value).join()` uses that hidden binding and an
explicit join whose call span begins at the original scope receiver. This also
applies when the completed result initializes a named let. Further chained
member calls and joins with arguments refuse. Tasks without an explicit join
have a scope-exit join.

Resolver allocation is deterministic across the entire file. Scope 0 is the
file root. Each function, in source order, allocates parameter/body scopes,
then ordinary block and lambda scopes in lexical order. Its bindings allocate
parameters, all par tokens, ordinary declarations (including lambda parameters
and pattern bindings), then hidden spawn handles in source order. Hidden
handles use the same binding counter and 256-bindings-per-function bound; they
do not renumber earlier ordinary bindings. Task indices restart within each
par, while the 64-task bound applies to the whole document. The observer is the
source author: named displays are visible at at most 128 UTF-8 bytes; longer
names and compiler-owned handles have hidden/null displays. Display text is
never an identity input.

`LOGICAL-PATH` is explicit valid UTF-8, 1–4096 bytes, already NFC, relative and
slash-separated. Empty, `.` and `..` segments, NUL, Unicode Cc/Cf/Zl/Zp,
backslashes, absolute paths and leading ASCII URI schemes
(`^[A-Za-z][A-Za-z0-9+.-]*:`), including drive prefixes, are refused. A colon in
a later component or after a leading digit is not a scheme. The maintained C
predicate uses pinned utf8proc; the Kofun predicate uses generated canonical
decomposition/combining/composition/category data from that same pinned
Unicode 17 authority, with full canonical ordering and algorithmic Hangul.
It compares NFC bytes without changing the supplied spelling. File-identity
and lookup refusals precede logical-path/source processing and every output
open. Physical input/output paths never enter an identity.
The existing anonymous-single-file package/FileId payload in
`bootstrap/stage2/semantic_producer.c:producer_prepare_source` is reused.
FileId commits that logical identity, not source content. ScopeId and BindingId
use the existing `kofun.stage2.scope/v1` and `kofun.stage2.binding/v1` frames over
raw FileId plus the ASCII `hir-scope:<resolver-number>` or
`hir-binding:<resolver-number>` key.

NodeId uses the existing `kofun.sidecar.node/v1` preimage: raw FileId, one kind
byte, then u32be start, end and occurrence. The par node is kind 4 (Scope),
from `par` through the closing block brace. The lambda node is kind 2
(Function), from `fn` through its complete expression/block body. Spawn and
explicit join nodes are kind 8 (Call), from their receiver through the call's
closing parenthesis. Each such kind/span pair is unique in this projection,
so occurrence is zero. The test fixtures freeze exact half-open byte spans
and independently recompute every identity. Par/Task/Join preimages remain §4.

Ordinary v1 HIR retains its existing refusals. This entry
validates lexical identities and lifecycle shape only; it does not check
captures, call effects or conflicts, accept parallel execution, or publish a
capability. The canonical source is executed through the existing bounded
host driver for pair agreement. `task concurrency-hir` is the lasting gate.

## 12. Production checked-place entry (#1221)

```sh
kofun-stage2 --emit-place-hir-v2 INPUT.kofun OUTPUT.json LOGICAL-PATH TASK-INDEX START END
```

This analysis entry selects one complete expression within a resolved task
lambda. Task index is the zero-based document task order; start/end are
nonempty half-open UTF-8 byte offsets. The three arguments use canonical
unsigned u32 decimal. The existing file/provenance/Unicode and alias-before-
publication rules apply. Invalid indices, token boundaries, expressions,
declarations and bounds refuse before replacing the destination. This entry
inherits §11's bounded lifecycle grammar. A block-bodied lambda supports the
full place corpus without widening the ordinary arrow-body grammar.

The resolver's use record supplies the base BindingId. A separate analysis
record graph resolves nested nominal owner types and field ordinals, with 64
record declarations and 64 fields per declaration. Forward nominal references
are valid; duplicates and unresolved field types refuse. Field carriers are
Int, Bool, Text, List[Int], List[Text] or another resolved record. The normal
backend's flat layout rules do not change. Nominal owner TypeId reuses the
synthetic-root ModuleId and tag-1 `type` NamespaceId, then the current symbol
TLV with module, namespace, declaration kind `record` and declaration name.
The projection contains that resolved TypeId and declaration ordinal. Field
renaming with the same owner TypeId/ordinal changes display only. Renaming a
type declaration can change its upstream nominal identity; this entry does
not replace the existing identity owner with a display-independent fiction.

A known candidate has the complete resolved base and zero to eight checked
field/slice projections. Slice receivers use the existing Int/Text lists.
Constants are exact signed i64, with canonical decimal and two's-complement
bytes from §5. Dynamic bounds require a checked Int expression. The bounded
checker covers resolved places, scalar literals, parentheses, Int arithmetic
and declared direct calls with checked argument types and arity. Local
initializers are rechecked; the ordinary inference fallback to Int is not an
authority for bounds. No expression is evaluated. Only well-typed candidates
that have no representable place become `unnameable-place`, including Int
arithmetic, checked direct calls and ordinary list indexing. An index remains
an index rather than an invented slice. Missing fields, invalid receivers,
non-Int bounds, invalid local initializers, malformed syntax, out-of-range
constants and reversed constant intervals refuse. All projections are checked; depth
9–64 produces `projection-depth-exceeded`, and depth above 64 refuses.
Expression recursion is bounded at 64.

Grouping preserves a checked place's resolved base and projections, including
grouped receivers such as `(item).field`; its original complete source span
is retained. The base display comes from the resolved binding, never the
opening parenthesis. Grouped arithmetic and calls remain unnameable. Argument
and list delimiters are checked before the single trailing-comma rule is
applied: leading or duplicate commas are E2S182, including in initializers and
dynamic bounds. One trailing comma after a member remains valid. A selected
lambda literal is refused until checked-body analysis is available; shape
alone cannot prove its body well typed. Resolved callable-typed parameter
places remain valid.

The private analysis expression graph allocates NodeId with the #303 frame,
domain `kofun.stage2.analysis-expression/v1`, payload raw FileId followed by
u32be start and end. One exact occurrence commits one complete source range;
there is no spelling hash, fabricated zero, or new KSE1 kind tag. Dynamic
bounds and unknown witnesses use these nodes. The private place/unknown rows
retain source ranges for later capture diagnostics. The checked candidate API
validates type facts before walking the projections. A deep checked place or
checked unnameable index retains its resolved base, type and full candidate
depth internally, so a later collector can exclude task-local bases before
public unknown projection. The public JSON schema and place/unknown preimages
remain unchanged.

The output contains §11's complete lifecycle phases followed by one place or
unknown, using the closed v2 schema and canonical order. Automatic observation
collection, capture merging, effects, conflicts, KSE2 publication and runtime
acceptance remain subsequent issues. `task concurrency-places` is the lasting
compiler/identity/bytes/diagnostics gate; `task concurrency-hir` remains the
independent lifecycle gate.

## 13. Production direct lexical captures (#1222)

```sh
kofun-stage2 --emit-capture-hir-v2 INPUT.kofun OUTPUT.json LOGICAL-PATH
```

This analysis entry checks direct task bodies and emits the complete closed
scope-HIR-v2 document. It inherits the lifecycle identities, logical-path
validation and publication protections in §11 and the resolved place and
analysis-expression identities in §12. All source checks and capture limits
must succeed before the destination is replaced.

The checker validates complete task statements, nested callable bodies and
the declarations supplying their values. The bounded source profile includes
Int/Bool/Text scalars, Int/Text lists, nominal-record values, enum payload
patterns, declarations, whole and indexed assignments, whole transfers,
returns, branches, while loops and nested lambdas. It checks initializer and
annotation agreement, assignment mutability and types, conditions and returns,
resolved call arguments and ownership modes, and local use after transfer.
Nominal-record and callable bindings remain immutable. Owning transfers use
the existing nominal carrier with Int/Bool fields; partial transfers and record
edit formals retain their refusals.
Unsupported source shapes refuse before publication. An invalid local-only
operation still refuses.
Resolver use rows and default inferred types are not checked-operation facts.
The source profile includes checked nested nominal fields and Int/Text list
places without requiring those analysis-only paths to fit ordinary C lowering.

Direct means lexical may-access. Both branches and each lexical loop body
contribute occurrences; nested lambda bodies contribute whether called or not.
Each callable is checked in its own return and ownership context. A resolved
base is task-local when its binding scope descends from the outer task's
parameter scope, including nested callable parameters, block/pattern locals
and later shadows. Those bases are excluded. An initializer such as
`let x = x + 1` still reads the enclosing `x` before the new binding is visible.
Callable-typed enclosing bindings are not omitted for a lowering convention.

| Checked operation | Direct observation |
| --- | --- |
| Value use, including a read/copy call argument | `read` on the maximal target |
| Valid whole assignment or edit actual | `edit` on its checked target |
| Valid owning whole transfer or take actual | `take` on its checked target |
| Dynamic bound, RHS, index or evaluated callee value | Its own checked operand observations |

Calls use the resolved callee declaration and one formal-slot mapping, including
labels, before assigning modes. A same-spelled shadow is a distinct callee.
Callable arguments must match the fixed arity, read Int parameters and Int result
of their declared callable signature. Passing a compound expression does not
apply a formal mode to every operand.
The checker preserves the existing ownership refusals, including partial take
and borrowing-to-owning escalation. Continuing branches merge possible-taken
bindings; taking a binding from outside the current loop body refuses. At
callable creation, every captured binding must still be available in the
enclosing ownership state. Checking a nested callable retains its own ownership
context and does not mark its enclosing execution state as already moved.
Nonlexical callee effects, recursion and missing-summary propagation remain
#1223; parent/task and cross-task conflicts remain #1162.

Each field/slice access contributes only its maximal checked path. Its receiver
prefix is not another capture, while dynamic bounds are visited independently.
A checked element index is reason 3 (`unnameable-place`), because the frozen KPL
vocabulary has no element projection. It is never rewritten as a one-element
slice. A checked depth-9..64 path is reason 2. Both retain their resolved base
internally so locality is tested before an unknown is materialized. Local deep
or indexed receivers contribute no external unknown; their external bounds or
indices still contribute. Invalid types, bounds or syntax refuse rather than
becoming unknown. Depth above 64 refuses.

An origin is the original maximal target's nonempty half-open UTF-8 byte span,
including grouping and projections but excluding assignment/take syntax. Its
NodeId uses §12's analysis-expression frame. Independent bound/RHS accesses
have their own spans. The producer retains these source facts for later KSE2
integration; this entry does not publish a semantic-event transaction.

Normalization uses §6 exactly: one capture per task and exact target, strongest
mode, unique origins ordered by start/end/raw NodeId, earliest-origin display,
and canonical target-byte order. Overlapping but unequal places do not merge.
Different unknown witnesses remain distinct. Displays never affect identity.

The fixed limits in §9 apply. The observation count is 256 external checked
occurrences per task after local-base exclusion and before exact-target merge.
Each occurrence is visited once; local reads consume no capture-observation
budget but still undergo source validation and resolver bounds. The limits are
64 document-total tasks, 64 captures per task, 256 origins per capture, 8 known
projections, 64 candidate projections, 128 display bytes, 8,384 records and
16 MiB canonical document bytes. Source or limit failures leave the destination
untouched and never publish truncated captures.

`task concurrency-captures-direct` is the lasting source gate. It compares the
maintained C CLI and canonical Kofun file entry with an independent complete
document oracle, using authored resolver identities, source byte spans, mode
facts and SHA/KPL/KUN preimages. It checks repeat/O0/O2/sanitizers, source
refusals with absent and preexisting destinations, lexical filtering,
projection and mode merging, and exact/over-limit boundaries. The independent
`concurrency-hir`, `concurrency-places` and `scoped-parallelism` gates remain.
Executable lowering of the bounded Int profile is checked separately by
`task scoped-parallelism-production`. An accepted field or slice projection
here does not imply that a backend can execute the corresponding edit.

## 14. Complete checked capture producer

The separate analysis-only entry
`--emit-complete-capture-hir-v2 INPUT OUTPUT LOGICAL-PATH`, and canonical
`emit_complete_capture_hir_v2_file(input, output, logical_path)`, extend §13's
checked lexical facts with same-unit call summaries. The direct entry retains
its independent semantics and gate. Both entries use the same closed v2 wire
schema, framing, normalization, file/alias validation and transactional output
boundary. This entry neither emits KSE2 transactions nor promotes a
runtime capability.

The complete entry first validates all source bodies under §13. A private call
edge is recorded only after resolving the declaration or lexical callable,
checking its signature/modes and assigning each actual expression to its
formal slot, including labels. The edge retains the full call's half-open
source span. Builtins/constructors with known local behavior have no additional
callee effect; their checked operands remain direct facts. Missing names,
invalid types, labels or ownership are source errors, not successful unknowns.
A checked callable parameter whose body is unavailable is distinct from an
unresolved source name.

A summary contains effects on resolved formal BindingIds, with checked
read/edit/take modes and field/slice paths. Named helpers resolve internal calls
in their declaration context, independent of a caller's same-spelled local
binding. A resolved lambda is summarized from its own formals and body. Its
unreconstructed free environment produces an explicit unavailable effect;
it never borrows a same-spelled named function's summary. Known formal-bound
validation obligations in that environment remain through resolved call
forwarding without reconstructing an environment place. Copying a scalar to
a callee-local variable retains the initializer read, without treating later
local edits as edits to the actual. Checked actual expressions materialized
as scalar temporaries similarly retain their operand reads without exporting
the temporary's edits. This profile performs no new points-to reconstruction.

Propagation visits callables and edges in source order, unions exact target
keys by strongest mode and repeats until unchanged. Each edge uses a frozen
input snapshot, including self edges. Empty cycles converge; recursive SCCs
propagate slot permutations and modes without accumulating call-stack origins.
The implementation either converges deterministically or refuses the complete
unpublished document at one of these explicit private analysis limits:

| Resource | Limit |
| --- | ---: |
| Named and called resolved-lambda bodies | 64 |
| Checked ordinary call sites, including known builtins/constructors | 1,024 |
| Exact target keys per callable | 256 |
| Fixed-point sweeps | 256 |
| Attempted effect substitutions in the solver | 1,048,576 |

Spawn lambdas are task bodies, not additional callable summaries unless they
are themselves resolved ordinary call targets. Unused named bodies count
because all named source bodies are checked. Limits apply before appending a
new key/work item. No partial summary or truncated wire document is published.

Instantiation uses the checked actual place's base and projection prefix,
then appends the callee effect's suffix. Owner TypeIds, field ordinals and
constant bound values retain their identity. A bare formal used as a callee
slice bound substitutes its corresponding checked actual: a constant becomes
the exact signed-i64 constant; at the outer task call a nonconstant uses that
actual expression occurrence's real analysis NodeId. Intermediate forwarding
preserves bare formal placeholders, including reordered argument slots. Equal
source text at different outer occurrences therefore yields distinct bounds.
Compound or callee-local bounds with no representable substitution produce
reason1 (`unresolved-call`) with their checked mode; they do not reuse a callee
NodeId as an invented actual expression. Instantiated constant lower/upper
pairs are checked again and inverted intervals refuse. This validation also
applies to unknown effects and materialized or task-local actuals. One
unrepresentable bound does not discard another slice's validation obligation.

Projection composition is exact through depth8. Depth9..64 becomes reason2
with its resolved base, candidate depth and unresolved bound templates
retained privately. Distinct pending templates remain distinct solver keys
even when final normalization gives them the same public unknown. Depth
above64 refuses, including a recursive path that continues growing after it
has become unknown. A checked element index remains reason3. Unavailable
bodies/environments are reason1; when the effect mode itself is unavailable,
its conservative mode is `take`. A known checked mode is retained for an
unrepresentable projection summary. Unknowns are never silently dropped or
represented as known truncated prefixes.

Every propagated observation uses the complete outer task call's span and
analysis-expression NodeId as its origin. Unavailable effects are re-witnessed
at that outer call. Multiple paths to the same unavailable reason at one call
produce one unknown with one witness/origin; separate outer calls remain
distinct. Original direct operations keep their own source origins. The
collector remains a lexical may-access analysis, including latent nested
bodies, rather than execution-path or task-conflict analysis.

Actual substitution and its validity checks occur before local-base exclusion.
Effects on a known task-local actual do not escape; their direct external
operand/bound reads still do. Multiple formal effects that instantiate to the
same target and outer-call origin normalize by strongest mode before counting
that call's observations. The §9 limit of256 retained observations is shared
by direct occurrences and these instantiated observations. Exact target merge,
origin uniqueness/order, display choice and global canonical ordering then use
§6 unchanged. The64-capture,8,384-record and16 MiB document limits remain in
force in the shared final renderer.

`task concurrency-captures` compares complete independent source expectations
against both production entries and the accepted capture model, with native
optimization/sanitizer and canonical repeats, source/limit refusals, public
capacity boundaries and transactional preservation. Its paired defect controls
exercise formal/actual resolution, missing unknowns and actual bound identity;
forced work/sweep exhaustion proves fail-closed publication. The independent
`concurrency-captures-direct`, `scoped-parallelism` and existing writer gates
remain required. Successful analysis does not establish scheduling, liveness,
conflict acceptance, parallel C lowering or execution.

## 15. Compiler capture transaction (#1225)

```sh
kofun-stage2-capture-events [--cancel-after source|lifecycle|captures] \
    INPUT.kofun LOGICAL-PATH OUTPUT.kse2 GENERATION
node tooling/typed-sidecar/emit-stage2-v2.mjs OUTPUT.kse2 SIDECAR.json INPUT.kofun
```

`bootstrap/stage2/capture_events_producer.c` is the producer. As with
`semantic_producer.c`, it is compiled in one translation unit with the
maintained C half of the canonical pair and calls its passes directly; the pair
is unchanged and `compiler.kofun` has no counterpart. It runs exactly §14's
pipeline and writes one complete KSE2 transaction (§7) for the result.
`emit-stage2-v2.mjs` validates that transaction with the #1224 reader, checks
the current source bytes and publishes the typed-sidecar v2 projection (§8)
atomically.

**Checked records, not text.** The capture section is the in-memory record set
that `--emit-complete-capture-hir-v2` would publish for the same arguments, in
its own canonical order, with displays dropped. The producer never resorts it.
Its lifecycle records must be byte-identical to the §11 render of the same
facts, and the complete set must extend them. Nodes and identities are derived
from the lifecycle fact rows and scope-HIR scope and binding rows that produced
those records. A derived NodeId, ScopeId or BindingId that differs from the one
a record names is a tooling failure. Source text is not re-parsed, command
output is not read, and a diagnostic is never a fact source.

**Nodes.** Every node is `validated`, with no dependencies and no diagnostic
IDs:

| Node | Kind | Span | Owns |
| --- | ---: | --- | --- |
| module root | 1 | whole source | PackageId, ModuleId, FileId |
| resolver scope (root, each par block) | 4 | scope-HIR open..close | its ScopeId |
| par | 4 | §11 par span | — |
| spawn call, explicit join call | 8 | §11 call span | — |
| task lambda | 2 | §11 lambda span | — |
| binding (par token, task handle, place base) | 3 in a `parameters` scope, else 5 | scope-HIR declaration span | its BindingId |
| record declaration of a field owner | 6 | top-level declaration | its §12 TypeId |
| origin, unknown witness, dynamic slice bound | 13 | the analysis expression | — |

Kind 13, `analysis.expression`, is added by KSE2 for §12's
`kofun.stage2.analysis-expression/v1` NodeId domain. Kinds 1–12 keep their
KSE1 meaning and `kofun.sidecar.node/v1` preimage, so labelling an analysis
expression with one of them would claim the wrong preimage. A KSE1 reader
still refuses kind 13. A compiler-owned spawn handle keeps its spawn span as
its declaration span (§11). Slice bounds are the one exception to the row rule
above, because no row retains a bound's span. A bound is matched against the
spans between token boundaries inside the origins of captures of the same place.
The match must reproduce its committed NodeId, and a bound with no match is a
tooling failure.

**Order.** Nodes are ordered by span start, then descending span end, kind and
raw NodeId, so the module root is first. Identities are ordered by their owner
node's position, then identity kind. The capture section follows, in the
record order of §6, and is followed by the diagnostic and end events. Source
fields are those of the KSE1 producer: edition `2026` and semantic
compatibility `stage2-semantic-v1`. There are no reference or fact events.

**Outcomes.** The transaction describes the analysis entry, not ordinary
compilation:

| Outcome | End | Exit class | Capture section | Diagnostics | Process exit |
| --- | --- | ---: | --- | --- | ---: |
| analysis succeeds | `checked`/`complete` | 0 | complete | none | 0 |
| first pipeline refusal | `failed`/`partial` | 1 | §11 lifecycle phases if they were rendered, else empty | one error | 1 |
| `--cancel-after P` | `cancelled`/`partial` | 0 | empty, lifecycle, or complete after `source`, `lifecycle`, `captures` | none | 1 |

Cancellation is observed only after phase `P` has committed, and no later
stage runs. A refusal before that point is still a failure. The error
diagnostic transports the compiler's own refusal: its stable code, a primary
span that is empty at the reported byte (or byte 0 when none is reported),
category `stage2`, template `stage2/CODE`, the module root as its affected
node, and at most 1,024 bytes of the refusal's first line as fallback, with
each run of bytes outside printable ASCII replaced by one `?`. Its identity is
the KSE1 producer's diagnostic identity, and it contributes no capture, node or
identity fact. The refusal line is also printed to standard output, as the
JSON entry prints it.

Some refusals come before any source is committed: the same file named as input
and output, an invalid §11 logical path, or a source span beyond u32. These
print `E2S35` and exit 1 without writing a stream. A bad argument or generation
exits 2. A resource or consistency failure is `ETS03`/`ETS04` on standard
error, exits 3 and writes no stream. This includes exceeding a §9 KSE2 limit,
which the producer never truncates. In every refusal case a prior destination
is preserved.

**Determinism and privacy.** The stream is a function of source bytes,
logical path and generation. It carries no display text, host path, address,
thread identity, time or schedule. Its only free text is the logical path, the
fixed source strings and a failure's bounded fallback. The sidecar projection
adds none. The capture-event fixtures outside the executable profile still
refuse with `E2S154` or an earlier unsupported form.

`task concurrency-capture-events` is the lasting gate. For every §14 positive
fixture it builds the producer at O0, at O2 and with ASan/UBSan, and requires
all repeats to write identical bytes. Each stream must decode, re-encode
identically through the independent #1224 encoder, and project a sidecar that
is identical across repeats. Its capture section must equal the accepted
model's projection of the independent source oracle. Every lifecycle, origin,
witness and bound node must have the kind and authored span that recompute its
NodeId, and every identity owner and binding or type declaration span must be
the one this section names. The gate also covers the failed-prefix,
cancellation, pre-source and over-limit refusals with preserved destinations,
KSE1 refusal of kind 13, repeated ordinary-compilation refusal after analysis,
and three paired producer defect controls.
