# Seeded match programs

Hand-written cases cover the constructs one at a time. This gate generates
combinations of nested constructors, Int literals, or-patterns, guards and
bindings, so a wrong verdict or a wrong arm shows up without anyone having to
think of the program first.

```sh
task adt-match-seeded                          # seeds 1..160
KOFUN_ADT_SEEDS=412 task adt-match-seeded      # replay one seed
KOFUN_ADT_SEEDS=1-4000 task adt-match-seeded   # a longer local search
```

[`cases.mjs`](cases.mjs) decides what is right without reading the compiler: it
enumerates every value of the scrutinee type and tries the arms in order. A
valid program must compile, and every call must return the oracle's arm at
`-O0` and at `-O2` with AddressSanitizer and UBSan. A program with a missing
or an unreachable pattern must be refused at the same place, and must not
replace existing C. Every twelfth seed is also compiled by the maintained
Kofun source, which has to publish the same bytes.

Two shapes are avoided until they are fixed: a flat statement match without a
following `return` (#1994), and a one-constructor enum in a nested pattern
(#1995).

Not generated: generic enums, `take`, Text or record payloads, and the profile
limits, which [`adt-usefulness-stage2`](../adt-usefulness-stage2/README.md)
covers.
