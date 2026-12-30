/* The public adapters return only the public carrier refusal. Observe the
 * private result at its consumption site and fail on duplicate issuance. */
#include <stdlib.h>
static char *checked_getenv(const char *name);
#define getenv checked_getenv

static char *observation;
static char *inputs;
#define KOFUN_AUTHORITY_FLOW_OBSERVE(source, hir, projection) do { \
    const char *profile = strstr(hir, "\nprofile|kofun.environment-authority/compiler-v1\n"); \
    if (profile) { \
        if (inputs) fail("duplicate environment inputs"); \
        inputs = owned_text(profile); \
    } \
} while (0)
#define KOFUN_ENVIRONMENT_OBSERVE(rows) do { \
    if (observation) fail("duplicate environment result"); \
    observation = owned_text(rows); \
} while (0)
#define KOFUN_STAGE2_AUTHORITY_API 1
#define main kofun_seed_main
#include "compiler.c"
#undef main
#undef getenv

static char *checked_getenv(const char *name) {
    if (strcmp(name, "KOFUN_DIAGNOSTIC_LOCALE")) fail("unexpected environment access");
    return NULL;
}

static void check_private(const char *data) {
    if (data && (strstr(data, "environment-io|") || strstr(data, "environment-action|") ||
                 strstr(data, "environment-check\n") ||
                 strstr(data, "profile|kofun.environment-authority/") || strstr(data, "entry-candidate|")))
        fail("private operation escaped");
}

static int run(const char *mode, const char *input, const char *c, const char *ir, const char *tokens) {
    Stage2AuthorityContext context = {0};
    int status;
    if (!strcmp(mode, "cli")) {
        stage2_active_authority_context = &context;
        status = compile_file(input, c, ir, tokens);
        stage2_active_authority_context = NULL;
    } else {
        /* A caller can reuse the same allocation for equal-length edits
         * and a shorter unit. Keep the address fixed across these calls. */
        static char buffer[32768];
        char *owned = read_file(input);
        const char *source = owned;
        if (!strcmp(mode, "buffer")) {
            size_t n = strlen(owned);
            if (n >= sizeof(buffer)) fail("oversized test input");
            memset(buffer, 0, sizeof(buffer));
            memcpy(buffer, owned, n);
            source = buffer;
        } else if (strcmp(mode, "api")) fail("expected cli, api or buffer");
        Stage2AuthorityResult result;
        if (!stage2_compile_outcome(source, &context, &result)) fail("API failure");
        status = result.exit_class;
        if (result.diagnostic) puts(result.diagnostic);
        check_private(result.program_ir);
        check_private(result.declaration_observations);
        check_private(result.scope_hir);
        check_private(result.scope_prefix_hir);
        check_private(result.semantic_observations);
        stage2_authority_result_destroy(&result);
        free(owned);
    }
    const Stage2StructuredDiagnostic *d = &context.diagnostic;
    fprintf(stderr, "diagnostic|%s|%" PRId64 "|%" PRId64 "\n",
            d->present ? d->code : "-", d->has_byte_span ? d->start : -1, d->has_byte_span ? d->end : -1);
    for (unsigned i = 0; i < d->related_count; ++i) {
        const Stage2DiagnosticRelated *r = d->related + i;
        fprintf(stderr, "related|%" PRId64 "|%" PRId64 "|%s\n", r->start, r->end, r->label);
    }
    if (inputs) {
        const char *row = inputs;
        while ((row = strstr(row, "\nio|")) != NULL) {
            ++row;
            const char *end = strchr(row, '\n');
            if (!end) fail("incomplete effect row");
            fprintf(stderr, "input|%.*s\n", (int)(end - row), row);
            row = end;
        }
    }
    free(inputs);
    inputs = NULL;
    if (observation) fputs(observation, stderr);
    free(observation);
    observation = NULL;
    return status;
}

int main(int argc, char **argv) {
    (void)stage2_ownership_outcome;
    if (argc == 6 && !strcmp(argv[1], "decision")) {
        char *value = environment_decision(argv[2], argv[3], argv[4], decimal_value(argv[5]));
        puts(value);
        free(value);
        return 0;
    }
    if (argc < 6 || (argc - 2) % 4) fail("usage: operations cli|api|buffer INPUT C IR TOKENS ...");
    int status = 0;
    for (int i = 2; i < argc; i += 4) {
        status = run(argv[1], argv[i], argv[i + 1], argv[i + 2], argv[i + 3]);
        if (argc > 6) fprintf(stderr, "exit|%d\n", status);
    }
    return status;
}
