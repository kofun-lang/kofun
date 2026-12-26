# Effect plans v1

An effect plan is a reviewable artifact that lists the effects a decision
program would perform, each together with the inverse entry that names its
undo. A program emits a plan as exact bytes through the C11 Stage 2 Core
path's ordinary `write_text`; a committing program accepts the plan only when
its digest matches an approved constant. This is the first convention of
governed delegation (#1825), recorded for
[#1826](https://github.com/kofun-lang/kofun/issues/1826) (2026-12-19).

**Every normative statement names the gate that fails if it is false.**

## Posture

A plan describes effects; it performs none. Emission is the only host
operation a v1 plan program makes, and its target is the plan file itself.
The inverse lines are carried, not proved: v1 requires the plan to *name*
each effect's inverse, and the format says nothing about whether that inverse
restores the effect — whether `restore-item` really undoes `archive-item` is
a claim about the executor a later version would need, not about this format.

The digest that binds a commitment is a binding to **bytes**, not to meaning.
Approval through a digest says: these exact bytes were reviewed. It does not
say the reviewed effects are wise, reversible in reality, or authorized. A
human reading of the plan's content stays outside every guarantee this
specification makes, and each gate below keeps that boundary visible rather
than papering over it.

## The format

A v1 plan is a byte sequence over printable ASCII and newlines:

- The first line is exactly `kofun-effect-plan/v1`.
- Every effect is one line `effect <verb> <argument>`, immediately followed
  by its inverse line `inverse <inverse-verb> <argument>` — same argument,
  adjacent lines, effect first. No line intervenes inside a pair.
- After the last pair, the final line is exactly `end`.
- Every line, including the last, is terminated by one `\n` (0x0A). The plan
  contains no other line, no empty lines, no trailing bytes after `end\n`.
- A verb or argument is one or more characters of `[a-z0-9/-]`; verbs and
  arguments contain no spaces. The empty plan is the header and `end` alone.

`effect` and `inverse` counts are equal by construction, which the gate checks
by shape rather than by trusting the emitter
(`task effect-plan`, `tests/conformance/effect-plan/run.sh`).

## Emission

The emitter is an ordinary Stage 2 Core program: it builds the plan as a
`Text` (literal lines and `text_concat`), optionally per element of a
`List[Text]` of items, and writes it with `write_text`. The plan's bytes are
identical across the two halves of the Stage 2 pair, across `-O0` and `-O2`
builds, and across repeated runs — the Core path's own determinism, which the
gate measures rather than assumes
(`tests/conformance/effect-plan/run.sh`, digest comparisons over the emitted
file).

The plan carries no timestamps, no paths from the producing machine, and no
identifier spelled from unbounded input: the same decision produces the same
bytes anywhere. A v1 plan is bounded by the Core path's own `Text` ceiling
(255 bytes per operation; the gate pins a plan at the boundary and one past
it, the way `core-text-io` pins its read and write bounds).

## Commitment

The committing program reads the plan file into the bounded `Bytes` carrier
(`stage2_bytes_read_file`), digests it with the production `sha256` include,
and compares the hex output against an approved constant with the Core path's
`Text` equality. On a match the program prints its named success line and
exits 0. On any mismatch it prints exactly

```text
refused: effect plan digest does not match the approved plan
```

exits 1, and writes no artifact. That line is a **protocol refusal of the
committing program**, not a compiler or runtime diagnostic: v1 introduces no
new diagnostic code, registers nothing in `tests/diagnostics/registry.tsv`,
and the gate pins the refusal's exact bytes so the protocol cannot drift
silently (`tests/conformance/effect-plan/run.sh`).

A one-byte mutation of the reviewed plan must be refused. The gate proves
this at the two edges that matter: the minor-looking change (one byte inside
a verb) and the trailing change (one byte after `end\n`).

## What v1 does not do

No effect is executed, no filesystem beyond the plan's own file is touched,
and no inverse is applied. There are no wrongness classes, no capability
grants, no plan signing, no multi-plan transactions, no plan expiry, and no
executor. The representation can be widened by a later version — a signed
digest, an authority column, an effect taxonomy — but v1's executable
surface is exactly: emit, shape-check, digest, commit, refuse.

The executive summary of the boundary, stated where a reader will find it:
**v1 moves delegation from narrative to artifact.** What the artifact promises
is reviewability and byte-stable approval; what it does not promise is
correctness of intent. That promise stays with the human who reads the plan,
and v1's design keeps their reading load honest — a plan is short, plain
ASCII, and diffable.
