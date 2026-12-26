# Reproducing the release evidence

Generated from `release/claims.json` by `task release-evidence`. Do not edit.

From a clean checkout:

```sh
task verify
task release-evidence
```

## External prerequisites

A gate whose prerequisite is missing must report a skip. It must never
report a pass it did not observe.

| Prerequisite | Claims that need it |
|---|---|
| `cargo` | `rust-crate-shim` |
| `cc` | `affine-resource-handle`, `benchmark-report-v1`, `bindgen-c-stage1`, `bounded-bytes`, `bounded-tzdb-producer`, `c-abi-profile`, `c11-function-calls`, `c11-list-int-values`, `compiled-visibility-interfaces`, `compiler-seed`, `decimal-arithmetic-v1`, `deterministic-fuzzing`, `diverse-double-compilation`, `documentation-index`, `enum-matching`, `fixed-decimal-v1`, `generic-functions-stage2`, `http-framework`, `macho64-ad-hoc-signing`, `macho64-image-writer`, `nominal-records`, `pe32plus-image-writer`, `positional-move-crossings`, `reproducible-bootstrap`, `scoped-parallelism-v1`, `self-recompile`, `stage2-core-lowering` |
| `clang` | `benchmark-report-v1`, `bindgen-c-stage1`, `diverse-double-compilation` |
| `gcc` | `diverse-double-compilation` |
| `node` | `benchmark-report-v1`, `bindgen-c-stage1`, `compiled-visibility-interfaces`, `documentation-index`, `generic-functions-stage2`, `macho64-ad-hoc-signing`, `macho64-image-writer`, `nominal-records`, `pe32plus-image-writer`, `positional-move-crossings`, `scoped-parallelism-v1`, `stage2-typed-sidecar`, `stdio-language-server`, `wasm32-arithmetic-core`, `wasm32-hostabi1-object-arena` |
| `qemu-aarch64` | `native-aarch64-function-calls`, `native-list-int-core`, `native-text-returning-calls`, `native-utf8-text-core`, `scoped-parallelism-v1`, `selfhost-native-corpus` |
| `readelf` | `bindgen-c-stage1`, `macho64-image-writer`, `pe32plus-image-writer` |

## Per-claim reproduction

| Claim | Command |
|---|---|
| `affine-resource-handle` | `task affine-resource-handle` |
| `arithmetic-core` | `task test` |
| `benchmark-report-v1` | `task benchmark-report` |
| `bindgen-c-stage1` | `task bindgen-c` |
| `borrowed-list-ownership` | `task stage2` |
| `bounded-bytes` | `task bounded-bytes` |
| `bounded-tzdb-producer` | `task tzdb` |
| `c-abi-profile` | `task c-abi` |
| `c11-function-calls` | `task stage2` |
| `c11-list-int-values` | `task list-int-values` |
| `checked-int64-contract` | `task check` |
| `cli-commands` | `task test` |
| `cli-framework` | `task cli-framework` |
| `compiled-visibility-interfaces` | `task visibility-filtering` |
| `compiler-seed` | `task bootstrap` |
| `decimal-arithmetic-v1` | `task decimal-arithmetic` |
| `deterministic-fuzzing` | `task fuzz` |
| `diverse-double-compilation` | `task selfhost-diverse-double-compilation` |
| `documentation-index` | `task documentation-index` |
| `elf64-image-writer` | `task native` |
| `enum-matching` | `task syntax` |
| `fixed-decimal-v1` | `task decimal-fixed` |
| `formatter-and-repl` | `task repository-check` |
| `general-native-lowering` | `task native` |
| `general-ownership-checking` | `task stage2` |
| `general-parser-type-checker` | `task stage2` |
| `generic-functions-stage2` | `task generic-functions-stage2` |
| `http-framework` | `task http` |
| `macho64-ad-hoc-signing` | `task native` |
| `macho64-image-writer` | `task native` |
| `module-aliases` | `task import-aliases` |
| `native-aarch64-function-calls` | `task native` |
| `native-constant-stack-returns` | `task native` |
| `native-int64-values` | `task native` |
| `native-integer-division` | `task native` |
| `native-list-int-core` | `task native` |
| `native-six-host-execution` | `sh tests/native-host-evidence/check.sh` |
| `native-text-returning-calls` | `task native` |
| `native-utf8-text-core` | `task native` |
| `native-x86-64-function-calls` | `task check` |
| `nominal-records` | `task records` |
| `pe32plus-image-writer` | `task native` |
| `positional-move-crossings` | `task move-call-crossings` |
| `public-re-exports` | `task re-exports` |
| `reproducible-bootstrap` | `task bootstrap` |
| `rust-crate-shim` | `task rust-shim` |
| `scoped-parallelism-v1` | `task scoped-parallelism-production` |
| `self-recompile` | `task selfhost-profile` |
| `selfhost-native-corpus` | `task selfhost-native` |
| `source-extension` | `task repository-check` |
| `stable-diagnostics` | `task diagnostics` |
| `stage2-core-lowering` | `task stage2` |
| `stage2-typed-sidecar` | `task typed-sidecar-projector` |
| `stdio-language-server` | `task lsp` |
| `syscall-file-round-trip` | `task stdlib` |
| `syscall-stdlib-api` | `task stdlib` |
| `test-skip-reporting` | `task test` |
| `wasm32-arithmetic-core` | `task wasm` |
| `wasm32-hostabi1-object-arena` | `task wasm-object-arena` |
