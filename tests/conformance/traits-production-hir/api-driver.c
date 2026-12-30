/* Exercise the compiler API used by the typed sidecar, once per input. */
#define main kofun_seed_main
#define KOFUN_STAGE2_AUTHORITY_API 1
#ifndef KOFUN_TRAIT_COMPILER
#define KOFUN_TRAIT_COMPILER "compiler.c"
#endif
#include KOFUN_TRAIT_COMPILER
#undef KOFUN_STAGE2_AUTHORITY_API
#undef main

int main(int argc, char **argv) {
    (void)stage2_ownership_outcome;
    if (argc != 2) fail("usage: api-driver INPUT");
    char *source = read_file(argv[1]);
    Stage2AuthorityContext context = {0};
    Stage2AuthorityResult result;
    if (!stage2_compile_outcome(source, &context, &result))
        fail("stage2_compile_outcome failed");

    /* Lexing commits byte spans internally. The CLI checks output files.
     * Trait inputs must stop before even a partial program or scope IR. */
    if (result.program_ir || result.parse_prefix_ir || result.parse_committed ||
        result.scope_hir || result.scope_prefix_hir || result.scope_committed ||
        result.semantic_observations ||
        (result.declaration_observations &&
         strcmp(result.declaration_observations, "kofun-stage2-declarations/v1\n") != 0))
        fail("trait input committed compiler output");

    const Stage2StructuredDiagnostic *d = &context.diagnostic;
    if (!result.diagnostic || !d->present || !d->has_byte_span)
        fail("missing compiler diagnostic or byte span");
    /* The CLI has the full diagnostic. Events carry its longest complete
     * UTF-8 prefix and mark any truncation explicitly. */
    size_t full = strlen(result.diagnostic);
    size_t kept = strlen(d->fallback);
    if (d->truncated != (full >= sizeof(d->fallback)) ||
        kept > full || memcmp(d->fallback, result.diagnostic, kept) != 0 ||
        ((unsigned char)result.diagnostic[kept] & 0xc0u) == 0x80u)
        fail("invalid event fallback");
    if (kept < full) {
        size_t next = kept + 1u;
        while (((unsigned char)result.diagnostic[next] & 0xc0u) == 0x80u) ++next;
        if (next < sizeof(d->fallback)) fail("event fallback ended early");
    }
    puts(result.diagnostic);
    fprintf(stderr, "%s|%" PRId64 "|%" PRId64 "\n", d->code, d->start, d->end);
    for (unsigned i = 0; i < d->related_count; ++i) {
        const Stage2DiagnosticRelated *r = &d->related[i];
        fprintf(stderr, "related|%" PRId64 "|%" PRId64 "|%s\n", r->start, r->end, r->label);
    }
    int status = result.exit_class;
    stage2_authority_result_destroy(&result);
    free(source);
    return status;
}
