# Environment authority composites

Stage 2 C11 carries these values whole: they can be parameters and results,
be moved with `take`, and are destroyed once when their owner goes out of scope.

- `EnvironmentPartition`
- `EnvironmentAttenuationFailure`
- `Result[EnvironmentAuthority, EnvironmentGrantError]`
- `Result[EnvironmentAuthority, EnvironmentAttenuationFailure]`
- `Result[EnvironmentPartition, EnvironmentAttenuationFailure]`

No source expression creates one of them, and this slice adds no `match` on them
and no field access. The probe in `probe.c` supplies the values to the compiled
helpers. Native and Wasm targets reject such a unit.

```sh
task environment-authority-affine-composites
```
