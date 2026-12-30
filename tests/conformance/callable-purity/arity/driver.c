/* #1943. Preserve the whole actual argument as the primary byte span. */
#define KOFUN_STAGE2_AUTHORITY_API 1
#define main kofun_seed_main
#include "compiler.c"
#undef main

int main(int argc, char **argv) {
    (void)stage2_ownership_outcome;
    if (argc < 2) fail("expected at least one callable argument fixture");
    Stage2AuthorityContext context = {0};
    for (int i = 1; i < argc; ++i) {
        Stage2AuthorityResult result;
        char *source = read_file(argv[i]);
        if (!stage2_compile_outcome(source, &context, &result)) fail("compile outcome");
        const Stage2StructuredDiagnostic *d = &context.diagnostic;
        if (result.exit_class != 1 || !result.diagnostic || !d->present ||
            strcmp(d->code, "E2S15") || !d->has_byte_span || d->truncated ||
            d->related_count || strcmp(result.diagnostic, d->fallback))
            fail("expected a complete E2S15 diagnostic with one primary span");
        printf("%" PRId64 "..%" PRId64 " %s\n", d->start, d->end, result.diagnostic);
        free(source);
        stage2_authority_result_destroy(&result);
    }
    return 0;
}
