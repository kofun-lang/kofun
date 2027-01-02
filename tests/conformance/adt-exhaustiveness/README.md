# Flat enum match diagnostics

`task adt-exhaustiveness` runs `fixtures/` through ordinary Stage 2. A fixture
with a `.stderr` golden is refused with exactly that diagnostic and writes no
C. One with a `.stdout` golden compiles and runs. Both halves of the compiler
pair must agree on every fixture.

The three `.kofun` files beside this page, with `expectations.kofun`, are the
capability corpus: `task adt-match-matrix` holds each backend's row to them.

Nested and generic matches are checked by `task adt-usefulness-stage2` and
`task adt-match-seeded`.
