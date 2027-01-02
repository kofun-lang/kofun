# Concrete enum declarations and constructors

`task adt` runs these fixtures through ordinary Stage 2:

- declaration and constructor errors (duplicate, ambiguous, malformed, arity,
  payload type), each with its exact diagnostic and no emitted C;
- payload enum arguments, returns and catch-all bindings, payload-free
  constructors as values, and inferred enum-returning calls, compiled and run;
- `stage2-payload/`, the single-`Int` payload checks.

Both halves of the compiler pair must agree on the refusals and the payload
cases. `statement_match.kofun` and `unknown_constructor.kofun`, with
`expectations.kofun`, are the capability corpus. One flat `Int`/`Bool` record
payload is `spec/adt-record-payload-v1.md`, gated by
`task http-client-errors`.
