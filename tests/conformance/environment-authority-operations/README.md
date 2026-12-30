# Checked environment operations

Run `task environment-authority-operations` for the compiler profile in
[RFC-0002](../../../rfcs/0002-environment-authority.md) and
[RFC-0014 §1](../../../rfcs/0014-explicit-host-authority-profiles.md).
The operation result is private to one compilation. A successful check
still stops at the first unavailable runtime carrier with E2S10.

The entrypoint, parameter bindings and affine walk retain their existing
owners. The operation query resolves the five qualified names and verifies
argument types and modes. It checks the value namespace, including user
constructors, before accepting a qualifier or a Result pattern. A consuming `match take` uses both Result arms.
A stored Result starts live after initialization and a payload starts live
at the arm's opening brace. A wildcard binds no name. Branch joins and
loop back edges use the same state transitions as authority parameters.
Reusing a consumed Result gives E354 for an owned authority or E2S123 for
a plain parse or read. Plain Results create no authority obligations.
General list signatures, field moves and Result propagation remain outside
this profile. The affine walk still rejects break and continue with E2S236.

## What the gate checks

- `profile.mjs` derives the portable spelling and set answers independently.
  An empty set, unknown membership and a missing result are distinct. An
  over-limit request precedes duplicate checking, which precedes widening.
- `cases.mjs` builds programs including failed attenuation, disjoint
  partition reads, a missing authority, a reused parent, and an out-of-grant
  read. An invalid literal or duplicate is a typed failure. A known widening
  or a known unauthorized read is E351 with the original granting site.
- `facts.mjs` checks nominal argument, operation, owner and result identities,
  byte spans, binding declarations, transfers and read effects. Mutations
  remove identities and moves, confuse unknown with empty and inject an
  unauthorized read. The [integrated gate](../environment-authority-compiler/README.md)
  checks E356 and cross-owner precedence with the same adapters.
- `check.mjs` compares the hosted compiler and both native adapters at O0
  and O2. The driver checks repeated requests, including mixed successes
  and failures in one process and different inputs at the same address.
  It intercepts environment lookups. Only the normal diagnostic locale
  query is permitted. The hosted compiler has no provider.
- `run.sh` checks that the public commands preserve the diagnostic and the
  previous executable and C files. The typed-sidecar suite also checks
  the two diagnostics through the live sink and a replay.

The internal checking view keeps source byte positions while the ordinary
Core validators check the surrounding statements. It cannot generate code.
Neither the view nor its ownership and key records enter public streams.
