/* The production seed plus two private entry points for link mutations.
 * No unchecked document is accepted by the public compiler. */
#define main stage2_seed_main
#define KOFUN_STAGE2_AUTHORITY_API 1
#include "../../../bootstrap/stage2/compiler.c"
#undef KOFUN_STAGE2_AUTHORITY_API
#undef main

static int boundary(const char *input) {
    (void)stage2_ownership_outcome;
    char *source = read_file(input);
    Stage2AuthorityContext context = {0};
    Stage2AuthorityResult result;
    if (!stage2_compile_outcome(source, &context, &result) || !result.diagnostic ||
        !context.diagnostic.present || result.parse_committed || result.program_ir ||
        result.scope_committed || result.scope_hir || result.semantic_observations)
        fail("the typed sidecar must not commit a bounded program");
    puts(result.diagnostic);
    int status = result.exit_class;
    stage2_authority_result_destroy(&result);
    free(source);
    return status;
}

int main(int argc, char **argv) {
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
    if (argc == 3 && !strcmp(argv[1], "--boundary")) return boundary(argv[2]);
    if (argc == 3 && (!strcmp(argv[1], "--checked") || !strcmp(argv[1], "--lower"))) {
        char *input = read_file(argv[2]);
        char *result = !strcmp(argv[1], "--checked") ?
            th_program(input, "unit.kofun") : tc_lower(input, 0, 5, true);
        int status = cp_error_p(result) ? 1 : 0;
        fputs(result, stdout);
        free(result);
        free(input);
        return status;
    }
    return stage2_seed_main(argc, argv);
}
