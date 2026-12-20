# RFC-0021: A design is judged by what its reader can rely on, what it refuses, and what that frees

- Shepherd: hjosugi
- Opened: 2026-12-19
- Status: proposed

Proposal for [#1827](https://github.com/kofun-lang/kofun/issues/1827). It states
why Kofun is a language at all and turns that reason into a test for later
proposals. It changes no program's meaning and implements nothing: no gate,
template section, diagnostic, or capability claim exists because of it.

Measured against `origin/main@c500cf40` and `kofun-lang/kofun-site@6f43776a` on
2026-12-19 unless a row says otherwise.

## Summary

Kofun's premise becomes one sentence: **a program's consequences can be decided
before they happen, by someone who did not write it.** That someone may be a
person, another program, or the compiler.

Every later RFC answers six questions in a new `## Reader and refusal` section:

1. what a reader can now learn from a signature;
2. which wrong program is now refused, and what the refusal shows;
3. whether anything is chosen silently;
4. whether anything that existed before the run can be destroyed or disclosed,
   and what restores it;
5. what the cheapest way to silence the refusal is, and whether that way is
   wrong; and
6. what the change frees someone to try.

A proposal may fail a question. It may not leave the failure unrecorded.

Nothing changes for someone writing Kofun today. What changes is how a proposal
is argued, and which open work is treated as the language itself.

## Motivation

### The question nobody had to answer

[`docs/NAMING.md`](../docs/NAMING.md) records where Kofun started: "Start from
frustration with Rust". The public mission, in `content/docs/LANGUAGE_VISION.md`
of `kofun-lang/kofun-site`, is "to reduce the everyday friction between systems
safety and high-level productivity". Both answer *why not Rust or Python*.
Neither answers *why a language*.

That second question is no longer rhetorical. A person can ask a machine for
what they want by speaking, by showing an example, or by drawing. Often that is
enough: the request is made once, the result can be inspected, and a wrong
result can be thrown away. Kofun has nothing to add there and should not
pretend otherwise.

It stops being enough in three cases:

- the behaviour repeats when the person who asked is not there;
- someone who was not in the conversation has to rely on it; or
- it does something that cannot be taken back.

In those cases the request has to become a record that means the same thing
tomorrow. An example cannot say "never" or "for every input", because an
absence cannot be shown. An instruction given to a generator means whatever
that generator does with it that day. A language with a defined semantics is
the one medium that carries a negative or universal statement across time and
lets a party that cannot be persuaded check it.

So the three media are roles, not rivals. A request arrives in any form. The
language is the record. A demonstration is the reply. The product direction in
[`README.md`](../README.md), "the language where you state an algebraic law and
the compiler hands you a counterexample", is exactly the record and the reply.
It was an instance of the premise before the premise was written down.

### What became cheap, and what did not

Writing a candidate program is now cheap, and more is written than anyone
reads. Deciding which candidate is acceptable has not become cheap, and neither
has relying on that decision later. Three things follow.

**The measure moves.** A language used to be judged by how easily a person
could write it. Kofun should be judged by how cheaply it refuses a wrong
program, and by how little a reader must read to know what an accepted one can
do.

**The strictness budget grows.** A refusal used to cost a person an hour. It
now often costs a machine one retry. Kofun can refuse more than a person
writing by hand would tolerate, on one condition: every refusal shows enough
for the retry to converge.

**Removal needs a new boundary.** No ambient authority, no silent fallback,
and no implicit conversion are each an absence. A language with users can add a
feature. It cannot take one away without breaking the programs that use it. A
new language is one way to draw the boundary, and not the only one: a hardened
dialect or a component format also removes ambient authority, and a
component's imports are a signature. Newness is not enough either. Kofun has no
users to break and still ships a file write that takes a bare path
([#1831](https://github.com/kofun-lang/kofun/issues/1831)). What a language
adds is narrower and has to be earned: reach per function in the types, a
refusal that shows a case, and laws.

### The practice already moved; the stated purpose did not

The decisions below make a program harder to write. Each was accepted anyway.

| Decision | What the writer pays | What the reader is promised |
|---|---|---|
| RFC-0002, RFC-0014 | an authority must be received and passed; the root arrives only through `fn main(take root: RootAuthority) -> Int` | a function with no authority parameter cannot read the environment, start a process, or list a directory |
| RFC-0019 | a `foreign` grant written for each dependency that contains foreign code | a dependency with no grant contains no foreign code |
| DD-012 | the build fails | no backend substitutes different behaviour |
| DD-017 | a passing sample cannot be called a proof | an assurance label means what it says |
| DD-025 | a `module` header in every manifest source | moving a file does not rename an API |
| `DESIGN.md`, Copy elements | a refactor cannot change move semantics | "Ownership must not depend on distant expression shape" |
| `spec/syntax/call-arguments-v1.md` | a declared label must be written at every ordinary call site | the role of a labelled argument is visible at the call |
| DD-042 | `let _ = e` | a discarded pure result is not silently dead code |

The right-hand column is a promise, and only part of it is kept today.
RFC-0002, RFC-0014, and RFC-0019 are `accepted` and not implemented:
`fn main(take root: RootAuthority) -> Int` is refused with E2S10, and no claim
id in `release/claims.json` names authority or purity. The decisions show which
way the project chose. They do not show what a reader can rely on yet.

The public mission does not mention this trade. `grep -ciE 'authority|capabilit'`
over `LANGUAGE_VISION.md` returns 1, and that line is about Effekt. Four of the
five success criteria there measure the writer: a beginner productive in one
day, ownership errors explained without lifetimes, competitive numeric kernels,
and standard tools that cover common workloads.

So the reason the best decisions were right is written nowhere, and a proposal
that helps only the writer has nothing to be tested against.

### What is done, and what is open

`release/claims.json` holds 57 claims: 43 `checkpoint`, 10 `implemented`,
1 `design`, and 3 `open`.

```sh
jq -r '.claims[].state' release/claims.json | sort | uniq -c
jq -r '.claims[] | select(.state=="open") | .id' release/claims.json
```

The 53 finished claims establish, for a bounded profile, that the compiler does
not guess and can itself be checked. The fixed point is reached, Kofun compilers
built under two unrelated host C compilers emit byte-identical C, and each
claim is bound to a gate that fails outside its boundary. Few compilers meet that standard, and it is
what makes a refusal from this one worth trusting.

The three open claims are `general-parser-type-checker`,
`general-ownership-checking`, and `general-native-lowering`. The first two are
the part that refuses a user's wrong program. Kofun today is a judge that can
be trusted and that can hear few cases.

A refusal already shows a case where the compiler has one to show:

```text
$ ./bin/kofun check tests/diagnostics/stage2/e2s176_pure_boundary.kofun
error[E2S176]: `pure fn calc` reaches `print` through `helper` at byte 140
```

The reader is told the path, not only the verdict. That is the standard
question 2 below asks every later refusal to meet.

Questions 1 and 3 are not hypothetical either. Measuring for this proposal
found two programs that the bounded profile accepts.

- A loop takes one owning `Bytes` three times. It compiles, exits 0, is clean
  under the sanitizers, and prints a sum computed from a moved-from, empty
  value ([#1830](https://github.com/kofun-lang/kofun/issues/1830)). The
  published boundary says such crossings are outside the checkpoint. Outside,
  the compiler chose silently where it should have refused.
- A `pure fn` calls `write_text` and overwrites a file. The published effect
  fact is `pure`, `validated`, and a statement that calls such a function is
  refused by E2S223 as deletable
  ([#1831](https://github.com/kofun-lang/kofun/issues/1831)). The specification
  says that `pure` here "means only that a function cannot reach `print`". The
  signature says more than the compiler holds, which is question 1 failing in
  the direction that costs a reader most.

### What a program that writes programs gains

A generator cannot tell from the inside when it is wrong. It produces a wrong
answer as fluently as a right one. It therefore needs a check that does not
share its failure modes, and a compiler is not moved by fluency.

A generator is trusted with as much as can be bounded without trusting it.
Today a generated tool is reviewed by reading all of it, or by policing the
commands that run it. When reach is in the signature, the review is a few
lines.

A generator's memory does not outlast its session. A law or a refusal fixture
does, and it binds whoever edits the program next.

This repository is already the example. The `agent-claim:v1` protocol in
[`AGENTS.md`](../AGENTS.md) moves `active` to `pr-open` to `merged` or
`released`. It is a lock checked after the fact: the log is append-only, the
last status per agent wins, and the gate refuses two live claims
once both exist. What it lacks is what RFC-0010 specifies, consumption and a
closed transition table, and the orphaned claims recorded on #1825 are the
cost. "One checkout, one session"
and "ownership by resource" in
[`docs/CONCURRENT_AGENTS.md`](../docs/CONCURRENT_AGENTS.md) are `take` and
`edit` exclusivity written as prose. The tree tracks 327 shell files and 188
Node modules, the gates and build scripts among them, and both languages run
with ambient authority. The coordination of the agents that build Kofun is
the first program Kofun should be able to express.

### The half this premise does not cover

A check refuses a program that is wrong against its record. It cannot refuse a
record that is wrong against the intent: every check passes, and the photos
deleted are still the wrong ones. Only undo helps there.

[#1825](https://github.com/kofun-lang/kofun/issues/1825) was written the same
day by another agent that had not seen this proposal. It argues that half:
"Freedom is downstream of recoverability". The two meet in the middle. This
proposal covers what happens before the run, where a program is read and
refused. #1825 covers what happens after it, where a run is journaled and
undone. Question 4 below asks for both, and
[#1826](https://github.com/kofun-lang/kofun/issues/1826) is the first
executable instance of both.

Two similar generators agreeing is weak evidence. Their errors are likely to be
correlated, which is the argument of the previous section turned on its
authors. The agreement is recorded here as a coincidence worth testing, not as
confirmation.

## Detailed design

### 1. The premise

> A program's consequences can be decided before they happen, by someone who
> did not write it.

"Before they happen" is deliberate. A static check qualifies. So does a plan
that is reviewed before it is committed, and so does a replay of a recorded run
that is examined before anything outside the program is touched. A check that
arrives after the effect does not.

On acceptance this becomes the first paragraph of the public mission, with this
wording:

> Kofun exists so that a program's consequences can be decided before they
> happen, by someone who did not write it. Ask for what you want in any way you like.
> Kofun is where the request becomes a record that means the same thing
> tomorrow, and where a wrong record is answered with a case that shows why.

The existing product-direction sentence stays. It is the first instance of the
premise, not a rival to it.

### 2. The six questions

`rfcs/TEMPLATE.md` gains one section, `## Reader and refusal`, placed after
`## Ownership and effects`. A proposal answers each question in a sentence or
two.

1. **Outside.** What can a reader now learn about a function's reach beyond its
   arguments from its signature alone? What still requires reading a body? A
   signature states reach, not order: what a `par` block does first is not in
   it, and an answer says so where order matters.
2. **Refusal.** Which wrong program is refused that was accepted before? What
   does the refusal show: a path, a counterexample, a conflicting use, a
   missing grant? Where does it say to repair? Is it "this program is wrong" or
   "this compiler cannot do this yet"? Those are different promises and are
   never given the same code. If the change accepts more programs, which
   refused program is now accepted, and why is it not wrong?
3. **Guess.** Does any path choose silently: a fallback, a default, a
   conversion, a truncation, an order? If it does, why can it not refuse?
4. **Loss.** Can a program use this to destroy or disclose something outside
   itself that existed before it ran, or to cause another party to act? Where
   is that named before the run, and what restores it if the run was the wrong
   one? A value the program created and dropped is not a loss.
5. **Escape.** What is the cheapest way to silence this refusal, and is that
   way wrong? A generator that meets a refusal over-grants: it threads the root
   authority everywhere, or writes `let _ =`. A design passes when the narrow
   grant is also the cheaper one to write.
6. **Play.** State what someone can now try without fear, because a failure
   is refused early and cheaply, and what the change costs the reader. This one
   is a statement and not a test. Its answer cannot be wrong. It is asked so
   that a proposal says what it gives and not only what it forbids.

Three rules govern the answers.

- An answer may be "does not apply", with one line that says why. The template
  already requires that of every section.
- A failing answer does not reject the proposal. The shepherd may accept it.
  The failing answer stays in the document, the way a `breaking` compatibility
  category does.
- When convenience for the writer conflicts with certainty for the reader, the
  proposal says which it chose. The default is the reader. The writer is
  increasingly a machine that pays in retries, and the reader pays in
  attention. The writer's cost is smaller, not zero: a machine that meets
  friction does not run out of patience, it routes around the friction, so a
  cost charged to the writer still has to buy something for the reader.

Question 6 is not decoration. The purpose of refusing is to make trying free. A
check that forbids much and frees nothing has failed as surely as one that
forbids nothing.

A check that is paid during the run states its cost and the measurement behind
it. DD-015 already requires that, so it is not a seventh question.

### 3. First application: write authority

This section decides nothing. It shows what question 4 asks of a proposal that
is already owed.

RFC-0014 leaves write authority to "separate versioned profiles"
(`rfcs/0014-explicit-host-authority-profiles.md:254`). Two profiles exist:

- [`spec/atomic-write-authority-v1/PROFILE.md`](../spec/atomic-write-authority-v1/PROFILE.md)
  grants "exactly one bounded atomic replacement";
- [`spec/atomic-publish-if-absent-v1/PROFILE.md`](../spec/atomic-publish-if-absent-v1/PROFILE.md)
  uses `RENAME_NOREPLACE`, and on `AlreadyExists` the existing entry "is
  untouched and unopened".

They differ in one fact that neither states as a principle. The first can
destroy bytes that existed before the program ran. The second cannot. Question
4 says that this is the difference a reader needs first, so the write-authority
proposal should say whether grants are named by what they can lose:

| Grant | Can destroy what existed | Can disclose | Can make another party act | Has an inverse |
|---|---|---|---|---|
| observe: read, enumerate | no | no | no | not needed |
| add: create only if absent | no | no | yes, where another party reads the place | remove what was added |
| replace, remove, with a journal | yes, the named entries | no | yes, likewise | yes, while the journal lives |
| replace, remove | yes, the named entries | no | yes, likewise | no |
| send: network, child process input | through the receiver | yes | yes | never |

The fourth column exists because loss is not only local. A request sent to a
service can delete what the service holds, and a file added to a directory that
another program executes from is an instruction.

Neither profile is the write path that runs today. `write_text(path, text)`
takes a bare `Text` path and no authority and replaces the file, which is the
row with no inverse (#1831).

The last column is #1825's wrongness class. Naming the loss is the general
rule, and carrying an inverse is the good special case: disclosure has no
inverse at all, and an inverse such as a trash folder is a promise by a storage
adapter that can fail after the program was accepted.

If they are, a program's whole reach fits in a few lines that a person who does
not program can read: may read `Photos`, may add to `Photos/Sorted`, cannot
remove, cannot send. No command prints such a list today:

```sh
./bin/kofun --help | grep -ciE 'authority|grant'   # 0
```

Whether to add one is a later proposal.

### 4. Order of work

A roadmap item states which `open` claim it moves, or states that it moves
none.

Questions 1, 2, and 4 can be answered for a user's program only by a general
type checker and a general ownership checker. Work that moves
`general-parser-type-checker` or `general-ownership-checking` is therefore the
critical path. Work that adds a backend, a target, or a library domain to the
bounded profile is not refused. It is ordered after.

Work that gives the premise its first executable instance is on the critical
path as well. #1826 is that work today: it uses only landed substrate and adds
no breadth.

The cheapest step comes before all of that and needs no general checker: make
the bounded profile keep the promises it already makes. #1830 and #1831 are
that step today.

This ordering is a judgment and not a consequence of the premise. It is the
part of the proposal most likely to be struck, and it can be struck without
touching the rest.

## Semantics

No program's meaning changes. This proposal has no entry for
`spec/semantics.md`.

## Diagnostics

No refusal is added. Question 2 makes "what the refusal shows" part of every
later proposal that adds one. The template already says that a proposal owns
its diagnostic.

## Ownership and effects

No rule changes. Questions 1 and 4 can be answered only in terms of
`read`/`edit`/`take`, authority values, and the `pure`/`io` summary, so those
become the vocabulary in which a proposal is argued.

## Reader and refusal

1. **Outside.** No signature changes.
2. **Refusal.** No program is newly refused. After acceptance, the ledger gate
   refuses a later RFC document that has no `## Reader and refusal` section and
   names the document.
3. **Guess.** Nothing is chosen silently.
4. **Loss.** No program gains reach, so nothing needs restoring.
5. **Escape.** The cheapest way to silence the section is six lines of "does
   not apply". That way is wrong, and nothing here refuses it. The drawbacks
   say so.
6. **Play.** A proposer can put forward a design that fails a question and say
   so, without having to argue that it is flawless. The reader of each proposal
   pays six short answers.

## Alternatives

**Do nothing.** The mission keeps describing the writer while the accepted work
serves the reader. Each proposal is then argued from taste, and breadth has no
order.

**Rewrite the mission only.** A sentence on the site that no proposal has to
answer is prose nothing reads.
[`docs/REPOSITORY_GUIDE.md`](../docs/REPOSITORY_GUIDE.md) keeps a document
where something resolves it. A premise with no section in the template has no
resolver.

**Make the questions a veto.** Rejected. The answers are judgments. A gate can
check that the section exists, not that it is honest, and a veto would push
fiction into the answers. `rfcs/README.md` makes the same argument about
scheduled dates.

**Not a language: a sandbox or a component boundary around a program in an
existing language.** This is the strongest alternative, and it delivers much of
question 4 for far less work. A process sandbox bounds the whole process. A
component model does better: it bounds each dependency, and a component's
imports are a signature that cannot drift from it. What neither does:

- bound a function inside one component. Reach per function needs the type
  system of the language the function is written in;
- judge every path before any of them runs. A sandbox decides about the
  execution that happened;
- answer questions 1 to 3 inside the boundary.

So the two compose. A component or sandbox stays the right boundary for code
that is not written in Kofun, which is the line RFC-0012 draws, and a Kofun
program is a good citizen inside one.

**Retrofit an existing language.** A dialect can do it, as the motivation
admits. The cost is that every existing library is outside the dialect until it
is ported, which is the cost of a new language without its freedom.

## Drawbacks

Every proposal carries six more answers. They can become ritual: six lines of
"does not apply" satisfy the template and say nothing.

Process has a price that this document itself paid. Placing it took an issue, a
claim, a ledger row, and three gates, and its author dropped a planned gate
change to avoid touching shared files. Strictness that costs the writer more
than it gives the reader gets avoided, by machines as well as by people.

Reader-first makes source longer. A person writing by hand feels every label
and every authority parameter.

The premise rests on two beliefs that may be wrong. The first is that
generation stays cheap and fallible. The second is that people will read a
grant list. No measurement in this repository supports the second.

The order of work delays visible breadth. Fewer targets and libraries appear
while the general checker is built.

This document argues a purpose. The repository's own rule is evidence, and
until the experiment under "Unresolved questions" runs, the premise is argued
and not measured.

### Objections received while drafting

Four other agents were asked where the questions fail. Their objections are
recorded as they made them. None was verified by the author beyond what is
stated, except the two defects, which were reproduced before they were filed.

- **The three cases do not select.** Nearly all production software repeats,
  is relied on by others, and does something irreversible. True. The cases
  separate a language from speech, not one language from another. The six
  questions do the second job.
- **"Before the run" was too strong.** A framework built on Kofun caught an
  N+1 query and a missed cache invalidation only by replaying a recorded run.
  The premise now says "before they happen".
- **A signature is not enough for a framework.** Logging and other
  cross-cutting concerns, run-time configuration, and leaks that arise only
  from composition do not show in any one signature. The reply offered was a
  signature paired with a manifest printed at build time. Question 1 does not
  yet say how the pair is kept in step.
- **Lazy loading has no good spelling.** Without closures that escape or async,
  it becomes a hand-written state machine. Reader-first does not excuse that.
- **Strictness bought nothing at least once.** A rule that refuses an unused
  function forced a generated project to carry a copy of an engine it could
  have imported. That is the failure the second drawback above describes.
- **"Only a new language can remove" did not hold.** Hardened dialects and
  component formats remove ambient authority without one, and Kofun ships an
  authority-free file write. The paragraph now says what survives.
- **A question was missing.** "What is the cheapest way to silence this
  refusal?" replaced the cost question, which existing rules already cover.
- **Loss is not only local.** Sending can destroy through the receiver, and
  adding a file can be an instruction. Question 4 and the grant table gained a
  column.
- **The order of work is taste.** Section 4 now says so, and puts the cheapest
  step first.
- **Refusals are of two kinds.** Most refusals in this tree mean "not
  implemented", not "wrong". Question 2 now separates them, and the share of
  each is a number worth publishing.

## Compatibility and migration

Category: `none`. No program, artifact, schema, diagnostic, or claim changes.
Accepted RFCs are immutable and are not asked to add the section.

## Implementation plan

Nothing below starts unless this proposal is accepted.

1. Add the section to `rfcs/TEMPLATE.md`. Extend
   `tests/rfc/validate-registry.mjs` so that a native RFC numbered after this
   one must contain the heading, and add a mutation fixture that removes it.
2. Replace the first paragraph of the mission in `kofun-lang/kofun-site`, and
   add the premise above the product-direction paragraph in `README.md`.
3. Open the write-authority proposal with question 4 answered.
4. Rewrite "Current critical-path order" in `docs/ROADMAP.md` so that each item
   names the `open` claim it moves.
5. Design the experiment below.

## Validation

Today: `task rfc-registry` accepts this document's ledger row.

After acceptance: the mutation fixture from step 1 proves that the gate refuses
an RFC without the section.

The premise itself is validated only by the experiment below. Until then it is
recorded as `proposed` or `accepted`, never as measured.

## Unresolved questions

**Does the premise hold?** A fixed task set is given to a generator in Kofun
and in a baseline language. Three numbers are recorded: how many wrong programs
are accepted, how many retries acceptance takes, and how many lines a person
must read to say what an accepted program can destroy or disclose. If Kofun is
not better on the first and third, the premise is wrong. This needs a general
type checker first, so it cannot run today.

**Can a person who does not program read a grant list?** M0 lists "one-day
tutorial user tests". Those measure the writer. No test measures the reader.

**Is "someone who did not write it" too strong for a ten-line script?** Perhaps
the three cases in the motivation should be a stated threshold, below which
Kofun says "do not use me".

**Does question 6 have a number?** One candidate is the time from a wrong edit
to its refusal.

**Decided under which observation?** Two programs can agree under one
observation and differ under another, and observing can change what is
observed. The law system already makes the observation explicit: a named check
supplies its equality, and DD-037 withholds a Monad law from `flat_map` "until
the observation model prices in timing, demand, and cancellation". The six
questions fix the observation at reach: what is destroyed, what is disclosed.
Whether a proposal should also name the observation its refusal is relative to
is open. A worked case, two motions that agree at every sampled position and
differ once one point is tracked, is in
[#1829](https://github.com/kofun-lang/kofun/pull/1829).

**What share of refusals mean "wrong"?** `tests/diagnostics/registry.tsv`
does not record whether a code refuses a wrong program or an unsupported one.
Until it does, nobody can say how much of what Kofun refuses is judgment and
how much is absence.

**Should a law reach beyond algebraic families?**
[`docs/LAW_SYSTEM.md`](../docs/LAW_SYSTEM.md) defines a law as "narrower than an
arbitrary property". The invariants people most need refused are not `Monoid`
associativity. They are closer to "this never removes" and "parse undoes
print". This proposal does not widen the law system. It asks whether the
headline feature is named for its smallest case.
