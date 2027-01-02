# Environment authority composites

Stage 2 C11 carries these values whole: they can be parameters and results,
be moved with `take`, and are destroyed once when their owner goes out of scope.

- `EnvironmentPartition`
- `EnvironmentAttenuationFailure`
- `Result[EnvironmentAuthority, EnvironmentGrantError]`
- `Result[EnvironmentAuthority, EnvironmentAttenuationFailure]`
- `Result[EnvironmentPartition, EnvironmentAttenuationFailure]`

A statement-position `match take r` over one of the three results moves the
active payload into its arm binding. Both arms, `Ok` and `Err`, are required,
each with a block body and no guard. The payload follows the same ownership
rules as a parameter and is destroyed when the helper exits.

`take p.delegated`, `take p.remainder` and `take e.authority` move one
authority out; the sibling field stays with its composite, and `e.reason` stays
readable. After one extraction the composite is no longer a whole value, so
using it as one is E354. Borrowing a field, like borrowing a whole owned value
into another call, is not supported.

No source expression creates one of these values. The probe in `probe.c`
supplies them to the compiled helpers. Native and Wasm targets reject such a
unit.

```sh
task environment-authority-affine-composites
```
