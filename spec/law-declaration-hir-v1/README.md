# Concrete law declaration HIR v1

`kofun-stage2 --emit-law-hir INPUT.kofun OUTPUT.json LOGICAL-PATH` resolves one
ground law family, one named implementation, and one check in an anonymous
source file. Both Stage 2 halves emit the same UTF-8 JSON document terminated
by LF. The logical path follows scope-HIR v2 and determines the existing
`kofun.id.file/v1` identity. Diagnostics precede publication and preserve a
pre-existing destination. The input and output must refer to distinct files.

The source model is specified in [the law design](../../docs/LAW_SYSTEM.md).
The bounded entry supports `Bool` and `Bool?` substitutions, first-order
schema slots, fixed-arity callable signatures, operation references and calls,
typed equation lambdas, and structural equality. The family, implementation,
check and ordinary function definitions can appear in any order. Domain
declarations retain source order. An `all_functions(input, output)` domain
uses the types of two previously declared domains. Checks can request
`bounded_exhaustive` or `proven_finite` under `standard`. Source limits are
16,384 bytes and 1,024 tokens; type nesting is bounded at 16 and expression
nesting at 32. Family, operation and domain names remain user-defined.

## Artifact

The root fields are `schema`, `file_id`, `functions`, `family`,
`implementation` and `check`. A declaration's `span` covers its identifier.
`declaration_span` covers the whole top-level declaration, operation signature,
or equation. All spans are half-open UTF-8 byte offsets in the same file.

- `functions` contains checked **signatures**. Source bodies are opaque to
  declaration analysis. Function names and parameter names have source spans.
- `family.slots` lists ground substitutions in binder order with a span for
  each ground argument. Operation parameters and results, equation parameters,
  and equation subexpressions all carry their substituted types. Callable
  types spell their argument vector explicitly, e.g. `(Bool)->Bool?` and
  `(Bool?,(Bool)->Bool?)->Bool?`.
- `family.equations` preserves declaration order. A parameter points to its
  typed domain. Each equation contains an equality with Boolean result,
  a left operand and a right operand. A `ref` points to the byte where its
  binding name begins. A `call` records a typed callee and ordered arguments.
  A `lambda` introduces a nested parameter scope and carries its body tree.
- `implementation` identifies the resolved family and maps each required
  operation to one declared function of the exact substituted signature.
  Every reference offset names a declaration within this artifact's file.
- `check` identifies the implementation, the ordered typed domains and their
  origins, the selected equality, the requested assurance, and the budget.
  These are inputs for future evaluation. The HIR contains no computed
  assurance, evidence identity, case counts, or executable proof.

## Private operation bodies

`kofun-stage2 --emit-law-operation-bodies INPUT.kofun OUTPUT.json LOGICAL-PATH`
validates the same declarations, then checks the functions selected by the
implementation. The compiler reads each definition from the same source using
its resolved name offset. Its signature must match the substituted operation
and take zero, one, or two `Bool` parameters with a `Bool` result. A single
`return` may read a parameter, give a Boolean literal, or join these operands
with `&&`. This closed expression grammar guarantees an empty effect set.
Unused function bodies remain opaque.

The private output carries the file and implementation identities and one
body per binding in source order. Each includes the binding's declaration
targets, typed parameters, empty effects, brace span and typed return tree.
A reference points to the byte offset of its own parameter. Conjunctions
preserve operand order. `E2S232` identifies the unsupported signature or
body token with a half-open byte range. A refusal preserves the destination.

`task law-operation-bodies` exercises both halves on the contextual identity
and the [Boolean conjunction example](fixtures/bool-and.kofun). Both `true`
and `false` type-check as possible identity elements. This step neither
evaluates equations nor issues evidence. The public v1 artifact is unchanged.

## Refusals and acceptance

| Code | Trigger |
| --- | --- |
| E2S228 | Invalid declaration syntax, an input outside the bounded profile, or an invalid publication request |
| E2S229 | Unresolved, missing, or duplicate declaration, binding, or domain |
| E2S230 | Operation signature, call arguments, equality operands, or domain type mismatch |
| E2S231 | Unsupported ground type, substitution, or carrier for equality or enumeration |

Ordinary `--compile-outcome` preserves its existing outcome for a file
requiring law evaluation. `task law-declaration-hir` invokes both compiler
dispatchers and verifies the source spans, targets, expression types and
tree shape of the [canonical Boolean/Optional example](../../tests/usability/06_monad_laws.kofun).
It also exercises a second family, forward resolution, contextual identifiers,
refusal bytes, output preservation and ordinary non-law compilation.

## Planning finite cases

[`case-plan.mjs`](case-plan.mjs) consumes the domain and binder projection of
a typed v1 document. `planCases(hir, {signal})` returns the ordered domain
sizes, equation counts, total, and a repeatable `cases()` iterator. The
signal is optional. Declaration IDs are the identifier start offsets in
this file. Neither names nor the order of references in a map selects a case.

- `Bool` visits `false`, then `true`. `Bool?` visits absence (`null`),
  then presence of `false` and of `true`.
- A total unary function is its vector of outputs in canonical input order.
  For `Bool -> Bool?`, the first table is `[null, null]`, the second is
  `[null, false]`, and the ninth is `[true, true]`.
- Equations follow declaration order and bindings follow parameter order.
  The last coordinate varies fastest in both truth tables and parameter
  products. Two parameters using the same domain vary independently.

The planner checks earlier carrier references and types, then counts the
entire check against the [standard budget](../../docs/LAW_SYSTEM.md) before
returning an iterator. It allocates each substitution and table on demand.
Invalid declarations, incomplete domains, excess cases, and cancellation
raise distinct internal errors. An aborted traversal cannot return a success
record. No operation runs and no assurance or evidence is produced.

Run `task law-case-plan` to check all 264 substitutions of the canonical
Optional fixture, the 12 Bool monoid substitutions, and the refusal boundaries.

## Boolean counterexamples

`task law-bool-counterexample` rebuilds the declarations and selected bodies
from the same private source for each run. Both compiler halves must agree
on the bytes of each projection. A file ID identifies a logical path. Even
identical declaration bytes can accompany a changed return expression.

[`evaluateBool`](evaluate-bool.mjs) binds operations and equation operands by
declaration offset. It accepts Boolean parameters, direct operation calls
and structural Boolean equality. It validates all operands before visiting
the first case. The ordered plan determines which disagreement is reported.
Each smaller single-coordinate substitution (`true` to `false`) precedes that
case in the complete Boolean product. Rechecking each in parameter order
confirms the fixed point and records the two sides of each shrink attempt.

One step visits a reference, literal, operation call, conjunction or
equality. Calls evaluate their arguments in order and conjunction stops at
the first false operand. The search and shrink attempts share the
`standard-v1` limit of 10,000,000 steps. Each step polls for cancellation.
The planner owns the 100,000-case cap. `cancelled` and `step-budget` stop
the traversal without a report. A complete traversal and a counterexample
are both internal observations. Neither grants assurance, authorizes an
optimization or writes reusable law evidence.
