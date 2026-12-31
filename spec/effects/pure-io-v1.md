# Bounded `pure` / `io` inference v1

Stage 2 infers one effect summary for every top-level function in a successful
bounded compilation unit. The lattice is exactly:

```text
pure < io
```

The direct `io` roots are the host builtins, defined in
[Host roots](#host-roots): `print` and every other builtin whose lowering reads
or changes something outside the program's own memory. A caller is `io` when it
can reach a root through the compiler's resolved top-level function-call
observations; otherwise it is `pure`. A value reference — a top-level function
named in value position — is one of those observations, as
[Function values](#function-values) defines. The monotone analysis computes
the least fixed point, so self-recursive and mutually recursive components
without a root stay `pure`, while a root makes every reaching caller `io`.
Divergence and panic remain `pure`: this summary does not claim termination or
totality.

The result is emitted as the existing typed-sidecar `effect` fact on each
function declaration. Its display is exactly `pure` or `io`. A function that
reaches `print` directly uses the public reason `effect-io-root-print`; one that
reaches another host root directly and not `print` publishes `io` with no
reason, as [Host roots](#host-roots) states. Transitive facts use
`effect-io-callee` and depend on the lexicographically first immediate resolved
`io` callee's function node, which names the explanation without copying a
possibly private identifier into a free-form reason string. That choice is
made after convergence, making it independent of declaration and traversal
order.

Inference runs only after Stage 2 reports a successful compilation. Unknown
calls therefore keep their existing compiler diagnostic and are never
optimistically classified. Failed or cancelled partial semantic-event streams
do not fabricate effect facts.

This slice has no effect rows or row variables, subtyping, polymorphism,
handlers, resumptions, capability checking, runtime change, or optimization
promise. The representation can be widened by a later version, but `pure` and
`io` are the complete executable set in v1.

## Host roots

A root is a builtin whose lowering reads or changes something outside the
program's own memory: a file, a process argument or stream, standard output or
error, or the file system's identity of a path. `host-roots-v1.tsv` in this
directory classifies every builtin that has a call form, meaning the builtins in
the arity tables of both halves of the pair and `print`, as `host` or `local`,
with a one-line basis, and the twelve `host` rows are the roots, in
the order a diagnostic prefers: `print`, `write_text`, `read_text`, `args`,
`stage2_bytes_read_file`, `stage2_bytes_stream_open`,
`stage2_bytes_stream_stdin`, `stage2_bytes_stream_read`,
`stage2_command_operand_count`, `stage2_command_operand_text`,
`stage2_command_stderr` and `stage2_same_file`.

**Member builtins** (decided in #1871). A member builtin is classified like a call-form builtin,
and the same gate sees it. Today there are 19 members:

- the eight `Int` bit members;
- `Decimal.parse`, `divide`, `round`, `format`, `from_int`, `from_float` and
  `from_fixed`;
- `DecimalError.code` and `Float.from_decimal`;
- `Fixed.from_decimal` and `Fixed.clone`.

Every one is `local`. The first host read accepted as a member is
`Environment.get` (RFC-0002). These rules mean it cannot arrive unclassified.

- **Key.** A member's row is keyed by its source spelling, `Receiver.member`, in
  `host-roots-v1.tsv`. The boundary and its diagnostics work on source, so the
  key is source. A lowering symbol would tie the table to the C11 backend. A
  dotted key cannot collide with a call-form name.
- **One list per half, read by the compiler.** Each half of the pair has a
  marked member table (`member-builtins:begin/end`), and it recognises a member
  only through that table. `int_bit_method_arity`, `numeric_conversion_result`
  and the Fixed member check each refuse a member with no row, with the
  diagnostic an unknown member already got. `task pure-boundary` fails when a
  member has no row, when a row names no member, or when the two halves' tables
  differ. So the table, the compiler and the rows cannot drift apart.
  `compiler.ensure_move` is not a member builtin. It is a compile-time
  assertion erased before lowering, and the Kofun half does not recognise it.
- **The charge.** A `host` member is charged where its static receiver is
  called. That is the `Receiver.member(` shape, matched by the receiver token
  (`static_member_call_path`). It needs no receiver type, and it adds no charge
  for a program's own `x.get()`. A member of a value receiver (`Int`) cannot be
  `host` in v1, and the gate refuses such a row: the scan cannot tell the
  receiver's type from its token. Typing the receiver from scope HIR, as the
  call-form roots now are (#1870), is the step that would lift that limit.
- **The other spellings are pinned.** `Receiver.member(` is the only form that
  lowers. `a |> Decimal.parse()` is refused (`E2S158`, `member_pipeline`) and
  `let f = Decimal.parse` is refused (`E2S102`, `member_value`). Making either
  executable has to revisit the scan.
- **How the charge is proved.** No member is a root yet, so the gate makes one.
  A mutant of both halves lists `Decimal.parse` as a host root. Each must refuse
  `host_member_root` with the same `E2S176` naming the member, and the
  unmutated compiler must accept it and print 5.

A `local` builtin is a function of its arguments, or a change to a carrier the
caller passed. A write through an `edit` parameter is therefore not a root:
that stays the separate work *Resolved conflicts* records. `fail` ends the
process and writes nothing. Divergence and panic remain `pure` as above. A
panic writes one line to standard error and exits 1, and the function stays
`pure`: `error[R010]` for an arithmetic failure, and the same shape for the
failures a builtin's own lowering reports, such as `error[R020]` from a
`text_slice` out of range. A `local` builtin can therefore write one diagnostic
line when it is given a bad argument. The line reports that the program
stopped. It is not output the program chose to write, and no root is charged
for it.

`stage2_bytes_stream_stdin` reads nothing itself. It selects the one open
stream that a later `stage2_bytes_stream_read` consumes, which is state no value
in the program carries, so it is a root.

A gate holds the names, not the classes. `task pure-boundary` runs
`tests/conformance/effects/host-roots/check.mjs`, which reads the builtins in
the arity tables of both halves of the pair, adds `print` by hand because
neither table lists it, and fails when one has no row, when a row names no
builtin, or when the root tables in either half differ from the `host` rows. It
does not check that a row's class is right: a file-writing builtin entered as
`local` and left out of both root tables passes. Each class is a reading of its
row's basis, made in review.

A root is charged where it is called, `name(`, and for `print` alone where it
is named as a value. The match is by spelling, as it is for any function name
([Function values](#function-values)), with one resolution: a unit that declares
a top-level function with a root's name calls that function, exactly as
lowering resolves the call, so the name is charged through the declaration's
own summary and not as a root.

Lexical resolution looks up a bare argument in the program's bindings.
`let args = [x, x]` followed by `len(args)` reads a local (`host_local_name`).
A parameter or local named `print` also keeps its value (`print_bindings`).
The same holds for a module constant (`host_module_print`, #1950). Passing
that constant as an argument reads its Int value. Calling `print(...)` in
the same unit still reaches the builtin. An assignment to a local named
`print` goes through the usual mutability checks, including indexed writes.
Builtins have no first-class value in this profile. An unbound `print` in
`apply(x, print)` gives `E2S35` at that identifier before any C is emitted
(`e2s35_print_value`, #1869). `task pure-boundary` checks the other eleven
host names in argument position (`host_value`).

The earlier effect checks keep their diagnostic precedence. Passing `print`
to a parameter requiring a pure callable gives `E2S218`
(`impure_root_argument`). Passing it to an ordinary callable parameter inside
a `pure fn` gives `E2S176` (`callable_root`). Since #1870 that check resolves
the spelling first, so a local function value named `print` passed the same way
is the local and the `pure fn` is accepted (`host_print_local_value`). A refused
program publishes no inferred effect.

A root is charged only where the program reaches the builtin. Since #1870 the
boundary resolves a root's spelling with scope HIR before charging it. This is
the resolution the lowerer uses to decide whether a call is the builtin
(`call_resolves_to_builtin`). A callable parameter or a local function value
spelled like a root and then called is the program's own callable. The function
that calls it stays `pure`, and so does its published effect
(`host_called_binding`, `host_called_local`). A shadow does not mask a real
call. In `host_called_shadow_real` another function calls `args()`, and the
refusal names that function. In `host_called_local_outer` the outer `args()`
follows the block that declared the local, so it is refused directly. A record
field label is not a binding, so `Item(args: 1)` beside a real `args()` stays
refused (`host_field_label`). The boundary builds scope HIR only for an
annotated unit that spells a root other than as a direct call. A unit whose HIR
cannot be built keeps the spelling answer, so a malformed program reports what
it reported before. A top-level declaration of `print` also governs a
statement call. The compiler checks its arguments, the effects of its body
and the normal rule for discarding the result. Only the builtin writes to
the host by virtue of its name. A call through a parameter or local named
`print` remains unsupported (#1890). The earlier purity check still charges
the spelling when no top-level declaration exists.

A name after a dot is not charged. `x.read_text()` does not call the builtin,
and today no member call lowers to a root. On a bare variable the
call is refused (`E2S32`, or `E2S168` on an Int). Since #1868 every other
receiver is refused before any C is written, also as `E2S32` naming the member:
a literal, a list literal, a parenthesised expression (a variable or a
concatenation) and a call result (`to_text(x)`, `Decimal.from_int(5)`), so
`"…".trim()` is refused at `trim`. Before #1868 those were dropped, and the
program read nothing. `host_member` pins the refusal inside a `pure fn`: a
member call never reaches the boundary, so the answer is `E2S32` and not
`E2S176`. The fixture watches only a member on a value receiver. The static
form is `host_member_root`; see the member builtins above.

The typed sidecar's v1 reason vocabulary holds one root reason, and it is true
only for `print`. A function that reaches another host root directly and not
`print` therefore publishes `io`, status `validated`, with no reason and no
dependency; a function that reaches `print` directly keeps
`effect-io-root-print`. The reason says that `print` is among the roots the
function reaches directly, not that it is the only one: a body that overwrites a
file and then prints is refused naming `print` and publishes
`effect-io-root-print`. Which root it was is in the compile diagnostic for a
program that is refused. For a function that is accepted and publishes `io`, the
root is in neither the sidecar nor a diagnostic, and its reader reads the body.
Naming host roots in the sidecar needs a new version and is a separate decision.
#1801 and #1802 lowered `read_text` and `write_text` without adding a root, so
`pure fn` accepted a function that overwrote a file;
[#1831](https://github.com/kofun-lang/kofun/issues/1831) closed that gap.

What #1831 did not close: `write_text` still takes a bare path and no
authority, and `io` does not separate printing from reading or from overwriting
a file. Nothing owns that split yet: RFC-0014 puts write authority in separate
versioned profiles and gives its three domains plain `io`, and #1244 is affine
authority state.

Where the boundary applies: `pure fn` is accepted in a source with no `module`
header, by `kofun check` and `kofun run` for the machine they run on. Under a
`module` header it is refused as `E2S50`, and `kofun build` for `x86_64-linux`,
`aarch64-linux` and `wasm32` refuses a source that contains it. The refusals
close, and they also mean the promise is made today only where a source has no
header and is built for the machine that checks it. No fixture pins the `E2S50`
refusal or the three target refusals; they were observed at the commit that
wrote this paragraph.

`bin/kofun` falls back to the Stage 1 compiler when Stage 2 exits 3, and Stage 1
has no notion of `pure`. That path is closed twice today: `E2S176` exits 1 and
is reported first, and Stage 1 refuses a source that contains `pure fn`: `EA103`
at the `pure` token for the program I tried. That is a parse failure on a word
Stage 1 does not know, not a refusal of a violated boundary. Neither is pinned.

The boundary is a statement about the call graph the compiler can see, and not
about what executes. `pure fn apply(f: (Int) -> Int, x: Int)`, handed an `io`
function by a caller that is not `pure`, is accepted, and the `io` function runs
while `apply` does: the effect is charged where the value is created, as
[Function values](#function-values) says. Declaring the parameter
`pure (Int) -> Int` refuses that argument (`E2S218`, `host_argument`).

## Function values

An edge is a may-call. A top-level function `g` named in value position inside
the body of `f` — passed by name as a callable argument, as in
`apply(noisy, x)` — adds the edge `f → g`, exactly as the call `g(...)` would.
The early boundary also charges `apply(print, x)` directly to the root under
the [precedence rules above](#host-roots). Only declared functions can supply
a bare top-level function value. The name must fill a whole call argument,
as decided by the compiler's own
`call_argument_position`. Anywhere else the name is refused (`E2S35`), so no
program using it there compiles and there is no other value position to
observe. The `pure fn` boundary below and the published `effect` fact ask this
one predicate, so they charge the same names.

The effect is charged where the value is created, not where it is called. A call
through a callable parameter — `f(x)` inside `apply` — names no top-level
function and adds no edge, so `apply` itself stays `pure` whatever it is handed,
unless its callable parameter is spelled like a host root ([Host
roots](#host-roots)) or like a top-level function, which is charged as that
function as the paragraph on shadowing below says. That is sound rather than
optimistic: every caller that hands `apply` an `io` function has already named
that function, and is `io` through the value it named. Passing a `pure` function
keeps the caller `pure`. The charge does not ask whether the receiver ever calls
the value: `ignore(noisy, x)`, where `ignore` never calls its callable
parameter, still makes its caller `io`. That over-approximation is the rule, not
an accident of it; a summary for `apply` or `ignore` that depended on its
argument would be effect polymorphism, which v1 does not have.

A function value has exactly two origins in this profile: naming a top-level
function, which adds the edge above, and a lambda, whose body lies inside the
enclosing function, so its calls are already that function's observations —
`let g = fn(y: Int) => noisy(y)` followed by `apply(g, x)` makes the
enclosing function `io` through `noisy` without any value edge.

A bare function name following an external label adds the same edge when
that label identifies a callable parameter. For example, given
`fn apply(via f: (Int) -> Int, num x: Int) -> Int`, the caller of
`apply(num: x, via: noisy)` reaches `noisy`. A parameter's internal name
does not supply an external label. The `callable_labelled_io` and
`callable_labelled` cases in `task pure-boundary` check both rules.

Returning a function by name, binding one to a local or at module level,
and storing one in a record field remain unsupported. Each would have to
add the same edge. As with calls, a parameter or local that shadows a
top-level function's name is charged as that function. This conservative
rule can classify a pure caller as `io`.

A callee reached through a value reference is explained like any other:
`effect-io-callee`, with the fact dependency naming the referenced function's
node. The reason vocabulary is unchanged.

## The `pure fn` boundary

The inference above is a summary this slice computes; it decides nothing. #1245
adds the one source annotation `pure fn`, the spelling #1241 froze, which
requires that summary to be `pure` for the function it prefixes.

It introduces no effect semantics of its own. The lattice, the root, and the
least fixed point are the ones defined above; the boundary asks that same
question at compile time, before a semantic-event stream exists, and refuses
the program when the answer is `io` — naming the root reached directly, or the
first call or value reference in the body that carries it, as `E2S176`. Because the answer is one
question asked in two places, an accepted program's published `effect` fact and
the boundary's silence have to agree, and `task pure-boundary` compiles the
same sources through both to check that they do.

That is an ordinary Stage 2 code and deliberately not an `E3xx` one. The `E3xx`
space holds RFC design identities that no emitter produces yet, and every band
in it is allocated or is a gap beside its owner — including `E350`-`E356`,
where RFC-0002 and #1241 reserve `E356` for the environment-specific violation
the integration child will emit through this same query. The boundary is
checked after the authority refusals, so a program with both faults answers
with the authority one.

A refusal is a compilation failure, so it happens before the inference above
runs and no effect fact is published for that unit. `pure` outside the position
before `fn` remains an ordinary identifier, and an unannotated function that
reaches a root is still inferred `io` rather than refused.

The annotation publishes nothing of its own. A boundary fact beside the
`effect` fact would need a typed-sidecar fact kind, a public reason, or a node
kind, and all three are declared in files that
`spec/concurrency/scoped-captures-v1/v1.sha256` freezes — §10 of that contract
states that no v1 file is extended in place. So the checked query is the whole
interface in v1: a consumer asks it, rather than reading an answer the
sidecar carries. Publishing the assertion is a typed-sidecar version bump.

`pure fn` is the whole surface. `io fn` is not an annotation: the profile named
one spelling, and the other word in the same position stays the unknown
visibility modifier it already was. A later version that wants it has to say so
rather than inherit it by omission.

## Discarded pure results

**Accepted semantics, implemented by both halves of the Stage 2 pair.** It
records the decision on
[#1714](https://github.com/kofun-lang/kofun/issues/1714), which the decision
owner accepted on 2026-10-04 as amended by the argument-effect rule. The ledger
indexes it as `DD-042`. #1730 implemented the refusal as `E2S223`; the
`Behavior before the refusal` table records the measurement that motivated it.
The decision owner resolved the two open conflicts on
2026-11-23; *Resolved conflicts* records the answers in place of the questions.

### Behavior before the refusal

Measured on `origin/main@7d2caf6f3fa3bf733533b08ccf20b6551c3e13f0`,
2026-10-04, where `twice` is `fn twice(x: Int) -> Int { return x + x }` and
`noisy` is the function in the program under *Arguments carry effects*:

| Statement in `main` | Command | Result |
|---|---|---|
| `twice(21)`, then `print(1)` | `bin/kofun check` / `bin/kofun run` | `ok`, exit 0 / prints `1`, exit 0. `--emit-typed-sidecar … --generation 1` publishes `twice` as `pure`, status `validated` |
| `1 + 2` | `bin/kofun check` | ``error[E2S10]: unsupported Core statement at byte 23``, exit 3 |
| `let _ = twice(21)`, then `print(1)` | `bin/kofun check` / `bin/kofun run` | `ok`, exit 0 / prints `1`, exit 0 |
| `forward(noisy, 7)` | `bin/kofun check` / `bin/kofun run` | `ok`, exit 0 / prints `7`, exit 0. The sidecar publishes `forward` and `main` as `pure`, `noisy` as `io` |
| `twice(noisy(3))` | `bin/kofun run` | prints `3`, exit 0 |

On that revision, a statement could discard a call's result without a diagnostic.

### The rule

A statement that is a call and nothing else discards the call's result. Such a
statement is refused when all four conditions hold:

1. the call's result type is not `Unit`;
2. the callee is a top-level function whose `effect` fact is `pure` with status
   `validated`;
3. every argument's own summary is `pure`; and
4. the callee declares no `edit` parameter.

An argument's summary is what evaluating that argument contributes under the
observations the first section defines. It is `io` when the argument calls a
function whose summary is `io`, a host root included, or names one as a
value; otherwise it is `pure`. An argument that names a top-level function
counts as that function's effect, which is the same edge #1711 adds to the
published fact.

The refusal is fatal, like every registered diagnostic. Kofun has no non-fatal
diagnostic class — at the commit above `tests/diagnostics/registry.tsv` has 213
rows that exit `1`, one that exits `2`, and none that exit `0` — and this rule
does not add one. Its code is an ordinary Stage 2 code that the implementation
allocates and registers; this section allocates none.

This does not extend the shadowing rule in
`spec/syntax/FOUNDATIONS_AND_CONTROL.md` (§ #41), which stands as written. That
rule keeps a linter's *opinion* about shadowing out of the compiler. Whether a
discarded result is useless is decided by a fact the compiler already computes
and publishes.

### Arguments carry effects

```kofun
fn noisy(x: Int) -> Int {
    print(x)
    return x
}

fn forward(f: (Int) -> Int, x: Int) -> Int {
    return f(x)
}

fn main() -> Int {
    forward(noisy, 7)
    return 0
}
```

`forward` is `pure`, and stays `pure` after #1711, because #1711 charges an
effect where a function value is named, not inside the function that calls it.
Yet the statement `forward(noisy, 7)` prints `7`. A rule that read only the
callee's fact would refuse a program with a real effect. Condition 3 accepts
this program because the argument `noisy` is `io`. `twice(noisy(3))` is accepted
for the same reason: `twice` is `pure`, but its argument calls `noisy`.

A call through a callable parameter or local, such as `f(x)` inside `forward`,
names no top-level function. It has no `effect` fact, so condition 2 never
holds and the statement is never refused. Condition 4 exempts a callee that
declares an `edit` parameter; *Resolved conflicts* records why.

A lambda written directly as a call argument is outside the current slice:
`forward(fn(y: Int) => noisy(y), 7)` as a statement is
``error[E2S12]: invalid expression statement at byte 142``, exit 1, on the
commit above. Under the first section a lambda's calls belong to the function
whose body contains it, so a lambda argument whose body reaches `print` has an
`io` summary when a slice admits one.

### Exemptions and the explicit discard

**A `Unit` result is exempt.** The first section keeps divergence and panic
`pure`. A `pure` call that returns `Unit` can therefore be made only for its
panic, as an invariant check is, and that is a legitimate use. Stage 2 cannot
express the case yet. It refuses a non-`main` function without an admitted
result type, so `fn check(x: Int) -> Unit` with a body is
``error[E2S15]: Core function `check` requires Int or concrete enum parameters and return``,
exit 1, on the commit above. The exemption is stated now so that admitting
`Unit` results does not turn every invariant check into a refusal.

**An effectful call is never refused.** When the callee is `io`, or any
argument is, the statement has an effect, and this section concerns only
statements that have none.

**`let _ = e` is the sanctioned explicit discard.** No new form is added. Flix
spells the explicit discard `discard e`, and Kofun does not adopt that. The
form already checks `ok`, as the table above shows. Measured on the same
commit, `_` in that position is an ordinary binding name, not a wildcard. A
second `let _ =` in one scope is
``error[E2S47]: duplicate binding `_` in lexical scope at byte 95; first declaration at byte 73``,
exit 1, and `return _` after `let _ = twice(21)` checks `ok`. The decision
owner resolved on 2026-11-23 that this stays as it is: `_` keeps binding, so
the sanctioned discard works once per scope and a second discard needs a
distinct binding name. Making `_` a non-binding wildcard is separate work.

### Only a validated answer refuses

The rule asks the question the published `effect` fact answers, and it acts
only on a `validated` answer. Like the `pure fn` boundary, it asks at compile
time, through the same query, so an accepted program's published facts and the
refusal's silence agree. A refusal fails compilation, so a refused unit
publishes no fact, as with `E2S176`. The rule never fires on a partial, failed
or cancelled semantic-event stream. It also never fires on a `provisional`,
`error` or `unavailable` fact (`spec/tooling/typed-sidecar.md`, § Fact status
lattice). A refusal resting on a fact the compiler could not validate would
reject a program on a guess.

The Stage 2 implementation asks the same lexical query the `pure fn` boundary
uses, `inferred_io_functions`, rather than reading a sidecar. That fixed point
answers `pure` or `io` for every declaration of a parsed program and has no
provisional state. The check runs inside lowering, after `parse_program` and
after every earlier refusal, and `discarded_pure_call_error` asks the query only
for a statement that is one call. So there is no partial, failed or unvalidated
answer for it to act on. A program whose call cannot be resolved is refused
earlier by `E2S16`, an authority misuse by `E353`, a `pure` promise by
`E2S176`, and a `Unit` result by `E2S15`; the discard refusal never replaces
those answers.

The compiler decides the refusal before sidecar projection. With
`--emit-typed-sidecar`, a refused call produces a partial, non-authoritative
document carrying `E2S223` and no validated effect fact. The projection budget
therefore does not enter into the decision. On the commit above, the concatenated program
that `tests/stdlib/benchmark-report-codec/check.sh` builds checks `ok`. With
`--emit-typed-sidecar` it fails with `ETS04`, because it declares 103 top-level
functions and the producer projects at most 64. The refusal applies to that
program as to any other that compiles.

### Ordering after #1711

#1711 merged on 2026-10-04 (`953284e9`), so the refusal lands after the fix it
was ordered behind. Before it, a function that passes an `io` function by name
was published `pure`: on the commit above, `main` in the program above was
published `pure` and printed `7`, and a discarded call to such a function, such
as `quiet(7)` in #1711's own reproducer, would have been refused although it
prints. #1711 also makes "names a top-level function" in condition 3 the same
edge that the published fact charges.

### Must-use is deferred

This section does not refuse discarding a `Result` or `Validated` from an `io`
call, which Flix does with `@MustUse`. Must-use is deferred to #1729. When it
is taken up, it starts from a compiler-known set of types, not a
user-declared attribute. Stage 2 has no `Result` runtime yet, and DD-036's `?`
is the primary consumer.

`spec/effects/validation-accumulation.md` (DD-034) already lists *"a
`Validated` result dropped without observing its state"* as a must-use refusal
condition of its own first implementation. This section does not amend that
text. The overlap is recorded on #1729.

### Resolved conflicts

The decision owner resolved both on 2026-11-23; #1730 implements the answers.

**Mutation through a borrow: exempt the callee.** The decision rests on a
discarded `pure` call being deletable without changing what the program does.
In this profile `pure` means that a function cannot reach a host root. It says
nothing about a write through an `edit` parameter, which DD-006 and
`spec/bytes-bounded-v1.md` § 3 admit. Measured on the commit above:

```kofun
fn put(edit buffer: Bytes, at: Int, value: Int) -> Int {
    stage2_bytes_byte_set(buffer, at, value)
    return 0
}

fn main() -> Int {
    let buffer = stage2_bytes_empty()
    stage2_bytes_assign_zeroed(buffer, 2)
    put(buffer, 1, 42)
    print(stage2_bytes_byte_at(buffer, 1))
    return 0
}
```

The sidecar publishes `put` as `pure`, status `validated`. Its result is `Int`,
and its arguments are a local and two literals. The first three conditions hold,
so a rule without condition 4 would refuse `put(buffer, 1, 42)`. Yet
`bin/kofun run` prints `42`, and deleting the statement would leave the byte at
`0`. Condition 4 therefore exempts any callee with an `edit` parameter, and the
tracked shapes — `codec_put16(ends, at * 2, end)` in
`tests/stdlib/benchmark-report-codec/codec.kofun` and `edit_relay(spare)` in
`tests/conformance/bytes-mutation/borrowed_carrier.kofun` — stay accepted.
Changing `pure` itself to exclude writes is left as separate work.

**A discard that can be written only once per scope: keep it.** As measured
above, `let _ = e` binds the name `_`, so a scope can use the sanctioned
spelling once. A second discarded result in the same scope needs a distinct
name: `let _second = twice(4)` after `let _ = twice(21)` checks `ok` on the
commit above. Making `_` non-binding in `let` would change what `return _`
means today, so the answer keeps `_` an ordinary binding and records the
limitation rather than changing the language here.
