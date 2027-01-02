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

No source expression creates one of these values, and there is no field access
yet. The probe in `probe.c` supplies the values to the compiled helpers. Native
and Wasm targets reject such a unit.

```sh
task environment-authority-affine-composites
```
