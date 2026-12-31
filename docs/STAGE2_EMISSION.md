# Working on Stage 2 emission issues

Start with the issue reproducer through `bin/kofun build`, including
`--emit-c PATH`. A successful syntax, inference, or sidecar check alone does
not prove that the emitted C compiles. `task emission-compiles` classifies every
tracked Kofun program and requires its exception ledger to match in both
directions.

The canonical pair is `bootstrap/stage2/compiler.kofun` and `compiler.c`.
Update both under the resource ownership rules in
[CONCURRENT_AGENTS.md](CONCURRENT_AGENTS.md). The C file is a maintained seed;
round-tripping the Kofun file does not execute its lowering logic.

| Change | Shared implementation point | Focused gate |
| --- | --- | --- |
| Whether a binding is read | `binding_is_read` excludes assignment targets when scanning resolved HIR BindingIds | `task unused-function` |
| C references for unused parameters and scalar/constructor locals | `unused_binding_discard`; callers retain initializer evaluation and cleanup | `task unused-function` |
| A lambda binding used as a value | `emit_primary` selects its lifted function symbol | `task unused-function hm-levels call-arguments` |
| Whole-carrier Bytes return | `emit_bytes_return` owns failure cleanup, transfer, then success cleanup | `task bytes-carrier bytes-mutation` |
| A temporary passed to a Bytes parameter | `emit_argument` requires `bytes_named_carrier_binding` before taking an address | `task bytes-carrier` |
| A Text into a Bytes carrier, and a checked range out as Text (#1322) | `emit_bytes_mutation_call` lowers `assign_text` and `text` like the rest of the family; the emitted `stage2_bytes_assign_text` writes exact UTF-8 bytes transactionally through `kofun_bytes_grow`, and `stage2_bytes_text` runs `stage2_bytes_text_check` (range, then the 255-byte limit, then one UTF-8 scan) and returns a Text slot or raises `R029`..`R032` with an empty result | `task bytes-text` |
| A file read into a Bytes carrier, and a byte read out of one | `emit_bytes_mutation_call` lowers `read_file` like the rest of the family; the emitted `stage2_bytes_read_file` fills a window before touching the carrier, and `stage2_bytes_byte_at` returns `int64_t` with `R025` on an out-of-range offset | `task bytes-mutation bytes-read-file` |
| A chunked read past the `read_file` ceiling, from a file or standard input (#1667) | The three builtin tables admit `stage2_bytes_stream_open`, `stage2_bytes_stream_stdin`, and `stage2_bytes_stream_read`; the stream family lowers through `emit_bytes_mutation_call` with the open and the standard-input selection carrier-free; and the emitted prelude — gated on the same raw-source `stage2_bytes_stream_` spelling in both halves — holds one open stream and returns the chunk count, `0` at end of stream, or a negative `Int` status on a refused open, an unreadable stream, or a spent allocator | `task bytes-read-stream` |
| Command operands and a standard-error line (#1666) | The three builtin tables admit `stage2_command_operand_count`, `stage2_command_operand_text`, and `stage2_command_stderr`; `emit_primary` lowers them directly; and the emitted prelude — gated on the same raw-source `stage2_command_` spelling in both halves — captures `argv` in `main` and defines the three helpers with `R034`..`R037` on the count, index, operand-length, and line-length bounds | `task command-operands` |
| An append to a bounded record list (#1698) | The three builtin tables admit `stage2_list_append` with the `RecordList\|Record` parameter row; `emit_record_list_append` checks that both arguments are bindings and that the element is the list's row, then writes the element by value into `elements[length]` only while `length < 128`, else `R038`; an annotated `[]` lowers to the empty carrier | `task http-client-headers` |
| A checked `HttpOrigin` construction (#1696) | The three builtin tables admit `stage2_http_origin` with the `Record` parameter row; `emit_http_origin_check` requires the record to be `host: Bytes, target: Bytes, port: Int` and emits `kofun_http_origin_check` over its fields and port; the emitted prelude — gated on the same raw-source `stage2_http_origin` spelling in both halves — refuses a host outside 1..255 visible-ASCII bytes without a comma (`R039`), a target outside an origin-form `/`-path of 1..2048 visible-ASCII bytes (`R040`), and a port outside `-1` or `0..65535` (`R041`) | `task http-client-origin` |
| Which positional calls consume a binding | `call_argument_parameter_property` resolves the slot; `move_positional_binding` and `move_positional_owner` bound direct calls and owning types, a record with a `Bytes` field among them (#1737) | `task move-call-crossings record-bytes-fields` |
| Which list append consumes its element (#1737) | `move_append_element` recognises the second argument of a direct `stage2_list_append(list, element)` and shares the `move_positional_owner` and `fixed_ok_move_position` checks with direct calls; `emit_record_list_append` still lowers the by-value write | `task move-call-crossings http-client-headers` |
| A flat record carried by an enum constructor (#1697) | `enum_payload_record_flat` admits a declared record of `Int`/`Bool` fields; `enum_constructor_payload_record` names it for one constructor; `emit_enum_value` and the annotated-`let` lowerer emit `Ctor(record)` through `emit_record_value`; the statement and value matches declare the arm binding through `enum_payload_declaration`, and the scope HIR types it as the record; a source that declares one gets `enum_widened_typedef` after its record declarations in place of `enum_classic_typedef`, with named initializers from `enum_value_braces`. The checked-capture HIR emitters refuse it with `E2S154`. See `spec/adt-record-payload-v1.md` | `task http-client-errors` |
| Whether a later name is the moved value | `move_same_binding` compares HIR BindingIds for every move spelling | `task move-call-crossings records call-arguments` |
| Trivial-record `edit` in the by-value ABI | `move_trivial_record` defines the shared type bound; `validate_move_record_modes` refuses the declaration | `task move-call-crossings` |
| A refusal's machine-readable location | The seed's `stage2_diagnostic_set` records the same primary span for the semantic-event consumer | `task move-call-crossings stage2-events` |

The discard helper does not decide whether a construct may lower, erase an
initializer, or change ownership. It is called after a declaration exists in
the current C scope. Other aggregate declaration paths still have their own
lowering; when extending one, explicitly check the unused-value case.

The Bytes helper accepts the lowered whole-carrier expression and the current
live-owner cleanup sequence. It checks `kofun_failed` before the move, while
all allocations still belong to named bindings. `kofun_bytes_take` only copies
fields and clears the source. The subsequent cleanup therefore skips the
moved-from storage and releases the other owners before returning the result.
If a future return form can fail while evaluating its address, first lower
that evaluation into a checked temporary; the whole-carrier invariant would
otherwise no longer apply.

The positional move helpers are not a general ownership pass. Their new slice
is a bare owning Bytes, Int/Bool-only nominal record, or nominal record with a
`Bytes` field passed to a direct, resolved current-file `take` parameter, or as
the element of a direct `stage2_list_append`. The move must be straight-line
from the body that declares the owner. A transfer of an enclosing owner in a
branch, match arm or loop is refused as E2S123 at the argument, with the
declaration as the related span. This applies even without a later use.
A fresh owner declared in the same body moves once per execution of that body.
The checks exclude lexical/member/indirect callees, borrowed arguments,
authority, `Text`-field and nested composite types.
Existing labelled and pipeline rules keep their earlier scope. A crossing invalidates the resolved
BindingId; a later shadowing declaration must not inherit the earlier move.
`boundary_driver.c` tests those component decisions using production-built HIR;
some excluded shapes remain outside full backend admission. Its compiler
mutations are separate from the complete-source diagnostic and runtime tests.

When adding a seed refusal, register its structured diagnostic as well as its
returned text. E2S181 originally passed the ordinary compiler golden but failed
the semantic-event producer because no observer captured its mode-token span.
The focused gate now checks the actual authority compile wrapper and mutates
away that registration; the complete event census checks every error companion.

Keep the original reproducer in a gate reachable from `task verify`. For an
emission defect, compile with strict C11 warnings, check observable behavior,
and reintroduce the defective output to prove the regression check fails.
For ownership, use real allocations and cover failure as well as success;
`tests/conformance/bytes-carrier/return_driver.c` demonstrates an emitted-C
probe with allocation counts and sanitizers.

Before integration, refresh the pair digests and manifest, run `task preflight`
and the static pair gates, then run `task verify` on a quiet machine. A change
to `Taskfile.yml` also requires `task release-evidence`. Run the full emission
census when changing C generation and remove every exception it proves stale.
The multi-hour branch-coverage measurement is a separate gate; its historical
ledger is not evidence that every changed branch was measured on this commit.
