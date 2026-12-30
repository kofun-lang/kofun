/* Inspect the private typed results and public artifacts on the same input. */
#define KOFUN_STAGE2_AUTHORITY_API 1
#define main stage2_seed_main
#include "../../../bootstrap/stage2/compiler.c"
#undef main

static void check_public(const char *data) {
    if (data && (strstr(data, "arm-result|") || strstr(data, "kofun-adt-match-results/v1") ||
                 strstr(data, "kofun-adt-pattern-ownership/v1")))
        fail("private result or ownership data escaped into an API product");
}

int main(int argc, char **argv) {
    (void)stage2_ownership_outcome;
    if (argc == 3 && !strcmp(argv[1], "--api")) {
        char *source = read_file(argv[2]);
        Stage2AuthorityContext context = {0};
        Stage2AuthorityResult result;
        if (!stage2_compile_outcome(source, &context, &result)) fail("compile outcome");
        int status = result.exit_class;
        if (result.diagnostic) {
            const Stage2StructuredDiagnostic *d = &context.diagnostic;
            if (!strncmp(result.diagnostic, "error[E2S30]", 12)) {
                if (!d->present || strcmp(d->code, "E2S30") || !d->has_byte_span || d->truncated ||
                    d->related_count || strcmp(result.diagnostic, d->fallback)) fail("incomplete result diagnostic");
                printf("%" PRId64 "..%" PRId64 " ", d->start, d->end);
            }
            puts(result.diagnostic);
        }
        check_public(result.program_ir);
        check_public(result.declaration_observations);
        check_public(result.scope_hir);
        check_public(result.scope_prefix_hir);
        check_public(result.semantic_observations);
        stage2_authority_result_destroy(&result);
        free(source);
        return status;
    }
    if (argc == 3 && !strcmp(argv[1], "--validate")) {
        size_t length = 0;
        char *source = read_file_with_length(argv[2], &length);
        KofunUnicodeError error;
        if (!kofun_unicode_validate_source((const uint8_t *)source, length, &error)) {
            char message[1024];
            kofun_unicode_format_error(&error, "en", message, sizeof(message));
            puts(message);
        }
        free(source);
        return 0;
    }
    if (argc == 4 && (!strcmp(argv[1], "--results") || !strcmp(argv[1], "--ownership"))) {
        char *source = read_file(argv[2]);
        char *result = ap_document_view(source, argv[3], false, true, !strcmp(argv[1], "--results"));
        bool failed = !strncmp(result, "error[", 6);
        fputs(result, stdout);
        free(result);
        free(source);
        return failed ? 1 : 0;
    }
    return stage2_seed_main(argc, argv);
}
