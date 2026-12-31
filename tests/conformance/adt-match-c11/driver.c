/* Exercise the public authority API and private match paths through one seed. */
#define KOFUN_STAGE2_AUTHORITY_API 1
#define main stage2_seed_main
#include "../../../bootstrap/stage2/compiler.c"
#undef main

/* Check row names only. A source string can mention a private marker. */
static void check_public(const char *rows) {
    const char *private_rows[] = {
        "kofun-adt-", "arm-result|", "joined-type|", "ao-move|", "mc-", "binding|p",
    };
    while (rows && *rows) {
        for (size_t i = 0; i < sizeof(private_rows) / sizeof(*private_rows); i++) {
            const char *prefix = private_rows[i];
            if (!strncmp(rows, prefix, strlen(prefix))) fail("private match row in API output");
        }
        if (!strncmp(rows, "use|", 4)) {
            char *id = pattern_record_field(rows, 4);
            if (*id == 'p') fail("synthetic pattern use in API output");
            free(id);
        }
        rows = strchr(rows, '\n');
        if (rows) rows++;
    }
}

/* --api [REJECTED] INPUT prints the ordinary IR or the same diagnostic as
 * --compile-outcome. A preceding rejected input exercises context reuse. */
static int api_input(const char *file, Stage2AuthorityContext *context, bool prior) {
    char *source = read_file(file);
    Stage2AuthorityResult result;
    if (!stage2_compile_outcome(source, context, &result)) fail("compile outcome");
    const Stage2StructuredDiagnostic *d = &context->diagnostic;
    int status = result.exit_class;
    check_public(result.program_ir);
    check_public(result.parse_prefix_ir);
    check_public(result.declaration_observations);
    check_public(result.scope_hir);
    check_public(result.scope_prefix_hir);
    check_public(result.semantic_observations);
    if (status) {
        char code[16];
        if (!result.diagnostic || sscanf(result.diagnostic, "error[%15[^]]]", code) != 1 ||
            !d->present || d->truncated || !d->has_byte_span || d->start < 0 ||
            d->end < d->start || (uint64_t)d->end > strlen(source) ||
            strcmp(code, d->code) || strcmp(d->fallback, result.diagnostic))
            fail("inconsistent structured match diagnostic");
        if (!strcmp(code, "E2S123")) {
            const Stage2DiagnosticRelated *first = &d->related[0];
            char spans[192];
            snprintf(spans, sizeof(spans), "at bytes %" PRId64 "..%" PRId64
                     "; %s at bytes %" PRId64 "..%" PRId64,
                     d->start, d->end, first->label, first->start, first->end);
            if (d->related_count != 1 || !strstr(result.diagnostic, spans))
                fail("missing original match move or inconsistent byte spans");
        }
        if (!prior) puts(result.diagnostic);
    } else {
        if (prior) fail("expected a rejected input before context reuse");
        if (result.diagnostic || d->present || d->has_byte_span || d->code[0] || d->fallback[0] ||
            d->related_count) fail("stale diagnostic after successful match");
        if (!result.token_span_committed || !result.parse_committed || !result.scope_committed ||
            !result.program_ir || !result.declaration_observations || !result.scope_hir ||
            !result.semantic_observations) fail("incomplete match API products");
        fputs(result.program_ir, stdout);
        fputs(result.scope_hir, stdout);
    }
    stage2_authority_result_destroy(&result);
    free(source);
    return status;
}

static void match_paths(const char *file, const char *batch) {
    char *source = read_file(file);
    char *inputs = read_file(batch);
    /* Each block has the substituted type, one arm and an empty line. */
    for (char *type = inputs; *type; ) {
        char *arm = strchr(type, '\n');
        char *end = arm ? strstr(arm, "\n\n") : NULL;
        if (!end) fail("incomplete pattern probe input");
        *arm++ = '\0';
        end[1] = '\0';
        char *result = mc_path(source, arm, type);
        puts(result);
        free(result);
        type = end + 2;
    }
    free(inputs);
    free(source);
}

int main(int argc, char **argv) {
    (void)stage2_ownership_outcome;
    if ((argc == 3 || argc == 4) && !strcmp(argv[1], "--api")) {
        Stage2AuthorityContext context = {0};
        if (argc == 4) api_input(argv[2], &context, true);
        return api_input(argv[argc - 1], &context, false);
    }
    if (argc == 4 && !strcmp(argv[1], "--mc-paths")) {
        match_paths(argv[2], argv[3]);
        return 0;
    }
    if (argc == 4 && !strcmp(argv[1], "--mc-lower")) {
        char *source = read_file(argv[2]);
        char *hir = read_file(argv[3]);
        char *result = lower_c(source, hir);
        fputs(result, stdout);
        free(result);
        free(hir);
        free(source);
        return 0;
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
    return stage2_seed_main(argc, argv);
}
