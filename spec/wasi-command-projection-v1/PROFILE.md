# wasm32-wasi-command1 source and runtime projection v1

#1098 froze the host-facing side of this target: the `wasi_snapshot_preview1`
import allowlist, the capability manifest model, the deterministic host
vectors, and the refusal rules. It deliberately changed no Kofun source
syntax, type, effect, entrypoint, or backend rule — which left the shipped
compiler with no normative way to say which *checked source operation* reaches
which import, or how a program's imports are derived at all.

This profile is that answer. It adds no compiler change, no runtime, no engine
installation, and no capability or release claim. `model.mjs` is the same
contract executable, so the parts an implementer is most likely to get wrong
can be mutated before any of it exists.

Option A — explicit command context and authority values — was selected on
[#1293](https://github.com/kofun-lang/kofun/issues/1293) on 2026-08-14. Option
B, compiler-only ambient builtins, contradicts the authority charter RFC-0014
accepted and bypasses #1193/#1241-#1246. Option C, a component-model/WIT
surface, exceeds the accepted Preview 1 core-module profile; its retirement
trigger lives in the host matrix policy, not here.

## What RFC-0014 already answers, quoted rather than restated

Six of this issue's eleven sub-decisions were closed by RFC-0014 after the
issue was written. This profile **quotes** them and adds nothing beside them,
because a second copy is a second thing to drift:

- the only root-aware entrypoint is `fn main(take root: RootAuthority) -> Int`,
  and a program defines that or `fn main() -> Int`, never both;
- authorities and live handles are `Owned`, and all handles and buffers are
  released on every path;
- filenames are `Bytes`, and `Text.from_utf8` is the explicit validated
  conversion;
- attenuation can only remove choices or lower limits;
- runtime failures are typed ADT variants, and host errno is bounded adapter
  detail rather than cross-platform semantic identity;
- WASI maps the same language contract to a preopen-relative adapter, and an
  implementation that cannot enforce the same stay-beneath and byte-name
  semantics refuses the profile.

## 1. Entrypoint and exit

`fn main() -> Int` keeps its exact meaning. The root-aware form is the only
one that receives authority.

A successful return of `N` exits with the **same bounded Int-to-exit-status
mapping the existing executable targets already use** — 0 through 255 — and
the observable status must match those targets in shared fixtures. Whether the
lowering reaches it through `proc_exit` or through `_start` returning is the
implementer's choice; the observable status is not.

## 2. The nine capabilities, as source operations

Each row is one checked operation requiring an authority value attenuated from
the root. **Source spelling alone never grants anything**: an operation that
cannot name an authority cannot appear in this table, and the gate asserts
that every row names one.

| operation | authority | capability | yields |
|---|---|---|---|
| `CommandContext.arguments` | command context | `arguments` | `List[Bytes]` |
| `CommandContext.environment` | command context | `environment` | `List[Bytes]` pairs |
| `Stdin.read` | stdin handle | `stdin` | `Result[Bytes, IoError]` |
| `Stdout.write` | stdout handle | `stdout` | `Result[Unit, IoError]` |
| `Stderr.write` | stderr handle | `stderr` | `Result[Unit, IoError]` |
| `MonotonicClock.now` | clock authority | `monotonic-clock` | `Result[Int, ClockError]` |
| `Random.fill` | random authority | `random` | `Result[Bytes, RandomError]` |
| `Preopen.open` | preopen directory | `preopen-read` | `Result[File, IoError]` |
| `Preopen.read` | preopen directory | `preopen-read` | `Result[Bytes, IoError]` |
| `Exit.exit` | exit authority | `exit` | `Never` |

Every one of #1098's 13 frozen imports is reachable from some row, and the
gate fails if one stops being.

### Bounded source forms for clock, random and exit

In the command backend, derive each owned authority at most once in the
outer block of root-aware main. The source forms are
`MonotonicClock.authorize(edit root)`, `Random.authorize(edit root)` and
`Exit.authorize(edit root)`. They grant no imports by themselves.
`T.release(take handle)` ends the corresponding local lifetime early.
The compiler rejects aliases, wrong handles, reuse and escape.

- `MonotonicClock.now(edit clock, id, precision)` takes a literal u32 ID
  and a nonnegative Int precision in ns. Omitting both selects ID 1 and
  precision 0. Only ID 1 reaches the host. Preserve nanoseconds exactly.
  A u64 above the Int maximum is a typed overflow. In the error arm,
  `ClockError.kind(e)` distinguishes Host (1), WrongClockIdentity (2) and
  Overflow (3). `ClockError.errno(e)` is zero for the latter two.
- `Random.fill(edit rng, n)` takes a literal 0 through 131,072. It borrows
  a command-owned byte range for one provider call, even for length zero.
  Only success publishes the Bytes. On provider error, clear any partial
  data and expose `RandomError.errno(e)`.
- Consume each Result with one exhaustive `match take` in its block.
  Each payload lives only in its own arm. Error details fit a Preview 1
  errno. Invalid host return codes trap.
- `Exit.exit(take quit, status)` consumes the authority and calls
  `proc_exit` immediately, including for zero. For the return mapping in
  §1 the backend requires the same grant for a reachable nonzero literal
  or computed status. Only a nonzero return calls `proc_exit` after main.
  Reject out-of-range literals. Trap on out-of-range computed Ints before
  narrowing or if `proc_exit` returns.

The [command example](../../bootstrap/wasm/README.md#clock-random-bytes-and-exit)
and `task wasi-command-clock-random-exit` exercise this subset.

### Read-only preopens

The [executable example](../../bootstrap/wasm/README.md#read-only-preopened-files)
uses the following subset on `wasm32-wasi-command1`.

- Derive one local `Preopen.authorize(edit root, "/fixtures")` in the
  outer block of root-aware main. Scope exit or `Preopen.release(take dir)`
  ends it. Only reachable uses need `preopen-read` and host imports.
- The guest alias is an absolute UTF-8 literal of 2–255 bytes. The child
  is a relative `Bytes.from_utf8` literal of 1–4,096 bytes. After the
  initial slash of an alias, both names have 1–64 slash-separated components
  of 1–255 bytes. Reject NUL, backslash, drive prefixes,
  a leading byte order mark, invalid UTF-8, empty components, `.` and `..` before lookup. Keep hidden
  names and compare encoded bytes exactly, without Unicode normalization.
- Bind `Preopen.open(edit dir, name)` and immediately `match take` its
  `Result[File, IoError]`. Discover at most 64 consecutive guest names
  from fd 3 in the supplied order. `fd_prestat_get` returning BADF ends
  the list. Only a match permits `path_open`. Request FD_READ alone,
  zero inheriting rights and no flags. A missing grant fails at build
  time. An empty mapping with a grant yields a missing-alias error.
- Start the Ok arm by binding `Preopen.read(take file, n)`. The File
  cannot be copied, dropped, converted to an Int or used again. Read to
  EOF with a literal byte ceiling of 0–65,536. Reserve one additional
  byte to detect overflow. Close once before dispatching the
  `Result[Bytes, IoError]`. Clear partial bytes on failure. Read errno
  takes precedence over close errno, then overflow. The invocation host
  reclaims outstanding files on traps and cancellation. A preopen or
  standard descriptor is never owned by the command.
- The [invocation host](../../tooling/wasi-command/preopen-host.mjs)
  accepts distinct guest aliases and regular-file bytes only. It rejects
  symlinks and overlapping file/directory entries. It reports NOENT for
  missing children and ISDIR for directory prefixes. The host must not
  resolve ambient paths. `fd_read` on descriptor 0 still requires `stdin`.

`IoError.kind(e)` distinguishes stream errno (1), WriteZero (2), missing
guest alias (3), byte limit (4), discovery errno (5), open errno (6), read
errno (7) and close errno (8). `IoError.errno(e)` returns the host's u16
errno or zero for kinds 2–4. Malformed successful output records or
out-of-range errno trap. `task wasi-command-preopen-read` exercises the
compiler, the frozen reference host and invocation cleanup.

## 3. Absent versus empty environment: no distinction is offered

Preview 1 cannot represent it. `environ_sizes_get` yields a count, so an absent
environment and an empty one are the same observation.

The projection therefore defines the environment as a possibly-empty pair list
and **explicitly claims no absent/empty distinction**. Refusing to fake a
distinction the ABI cannot carry is the decision, not an omission — and it is a
function in the model rather than a sentence here, so a future implementation
that invents one fails a check instead of passing a review.

RFC-0014's `unknown` key-set fact is a different question and is untouched.

## 4. Manifest

#1098's frozen manifest model is the accepted format, unchanged and
byte-frozen. Every v1 capability key is present with a Boolean value; a
missing, unknown, or non-Boolean key refuses.

The CLI takes one explicit manifest-path flag at build time. The manifest
bytes' SHA-256 binds into the artifact and the build record.

## 5. Import derivation, and the direction that matters

Emitted imports are exactly the pairs required by **checked operations
reachable in the program**, intersected with what the manifest grants.

Two consequences, and both are asserted:

- a **granted capability with no reachable operation emits nothing**;
- a **reachable operation without its grant is a compile-time refusal at that
  operation's span**, not a dropped import and not a runtime error.

Deriving imports from the manifest is the easier direction to write and it
passes every happy-path test, so the gate mutates the model to do exactly that
and requires the properties to catch it.

## 6. Trap boundary

Errno maps per RFC-0014's typed-variant rule. Adapter-contract violations trap,
and **traps are never dressed as diagnostics**. Only the explicit exit
operation reaches `proc_exit` before `main` returns. Cleanup happens on every
non-trap path.

## 7. Memory

One exported linear memory and none imported, on the existing `wasm32`
target's allocator model. The page ceiling is declared in the manifest and
enforced. Pointer, length, and alignment are checked at the adapter boundary,
and no borrowed guest memory is retained across calls.

## 8. Compatibility

Existing `wasm32` and `wasm32-hostabi1` artifact bytes stay unchanged; their
existing gates are the proof. #1098's host vectors stay byte-identical.

## The binding constraint

Per accepted RFC-0014, `check` may validate and publish typed facts while
`build` and `run` **refuse the root/environment carrier** until that carrier
exists (#1242-#1246). #1296's selector activation is therefore fail-closed
until then, which is the module-shell shape #1296 already describes.

## The gate

```sh
task wasi-command-projection-contract
```

14 properties over 10 operations and 13 frozen imports, then nine
implementation mistakes each of which must be caught **by a distinct set of
properties**. Two mistakes caught by the same set would mean the model cannot
tell them apart, and that is a failure rather than a pass.
