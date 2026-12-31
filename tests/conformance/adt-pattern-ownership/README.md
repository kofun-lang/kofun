# Ownership of ADT patterns

Run `task adt-pattern-ownership` to check the ownership pass in the hosted
compiler and the C seed at O0 and O2. The driver in this directory exposes
the private query. The command-line compiler uses the same checks before
lowering. The [C11 gate](../adt-match-c11/README.md) checks the resulting
dispatch, transfers and cleanup. Ordinary compilation can still diagnose
a Core restriction after ownership succeeds.

## Reading a trace

The input is the typed arm sequence from `adt-pattern-hir`. Coverage and
redundancy are checked first. A successful query returns
`kofun-adt-pattern-ownership/v1`, the logical file, and these events in order.

- A `snapshot` identifies the match, mode and resolved subject. Each `arm`
  records its alternative count. All alternatives share the arm's binding
  role. A `binding` retains its type, constructor/field path, access mode and
  byte range, and records whether the value can be copied. For a concrete
  enum, check every payload after substituting its arguments. A borrowed
  `Opt[Int]` may be copied. A single `Text` alternative prevents copying
  even when the other alternatives contain only scalars.
- A `guard` permits reads of the pending payload. The `rollback` edge leaves
  the subject available to the following arm. Only `select` grants the
  selected arm its borrow or its single whole-payload cleanup obligation.
- Each `use` names the role and its byte range. A read or copy leaves the
  obligation intact. A move or a result transfer discharges it. Nested
  paths can be borrowed. Field-level transfers are refused. Storing a
  whole payload in a record, list or enum transfers it. Computing a
  field or an element with a read-only call retains the original payload.
  Grouping a field leaves it a projection. A primitive Copy field may
  supply a result even when its containing record owns other fields.
  A function may share an enum constructor name. Calls in scalar contexts
  retain their parameter modes. Typed constructor slots store the payload.
- A nested consuming match uses `reserve` to keep the outer payload
  available for each pending guard. A `transfer` on each selection gives
  the inner match responsibility for that value.
- `fork`, `else` and `merge` identify the same branch point. Returning paths
  leave the join. Each `else if` runs along the preceding false edge.
  Continuing paths must agree on ownership. A nested consuming match
  affects only the selected path. The linear move check defers to the arm
  walk for the exact transfer sites in its successful trace. An unrelated
  Bool match does not clear those sites. The same walk checks an ordinary
  match subject consumed inside an enclosing branch or loop.
  A sibling may still copy a flat enum on its own path. An explicit
  nested take consumes even a copyable enum subject. An error edge
  from `?` runs its own cleanup and leaves the success path unchanged.
  Conditional moves in a short-circuit operand and a loop predicate are
  rejected. Ownership flow nesting is bounded at sixteen.
- A `drop` immediately before an `exit` discharges a remaining obligation.
  Exits cover returns, errors, arm values and block ends. The match's
  `join` records the original subject as available after a read and moved
  after a take.

`cases.mjs` states expected transitions and marks exact diagnostic bytes.
`model.mjs` reconstructs bindings and uses from typed patterns and replays
the trace with an independent state machine. It must catch a transfer in a
guard, missing and repeated cleanup, missing rollback, a changed place,
a second snapshot and a wrong join. It also catches a lost, duplicated
or premature transfer across a nested guard, and an eager move of a
reserved value. `check.mjs` compares both sources on
repeated and relocated inputs, checks declaration order and verifies the
ordinary compiler's diagnostics and output files. The native API must
agree and keep transfer sites out of public scope and event records.
A failed ownership check returns only the diagnostic and preserves any
existing output.
