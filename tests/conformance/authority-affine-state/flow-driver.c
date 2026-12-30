/* Compare the two production adapters, observing only the shared query.
 * This driver runs once per input so an earlier call cannot seed a result. */
static unsigned flow_count;
static char *flow_projection;
#define KOFUN_AUTHORITY_FLOW_OBSERVE(source, hir, projection) do { \
    if (!(source) || !(hir)) fail("missing authority query input"); \
    if (++flow_count == 1) flow_projection = owned_text(projection); \
} while (0)

/* #1921. Join the committed transfer to the successful walk in this
 * test process only. An earlier type or call error cannot commit it. */
#define KOFUN_AUTHORITY_ENTRY_OBSERVE(transfer) do { \
    if (flow_count != 1 || !flow_projection) fail("missing authority flow"); \
    Buffer joined; \
    buffer_init(&joined); \
    buffer_append(&joined, flow_projection); \
    buffer_append(&joined, transfer); \
    free(flow_projection); \
    flow_projection = joined.data; \
} while (0)

#define main kofun_seed_main
#define KOFUN_STAGE2_AUTHORITY_API 1
#ifndef KOFUN_FLOW_COMPILER
#define KOFUN_FLOW_COMPILER "compiler.c"
#endif
#include KOFUN_FLOW_COMPILER
#undef main

static char *output_name(const char *prefix, const char *suffix) {
    Buffer path;
    buffer_init(&path);
    buffer_append(&path, prefix);
    buffer_append(&path, suffix);
    return path.data;
}

int main(int argc, char **argv) {
    (void)stage2_ownership_outcome;
    if (argc != 4 || (strcmp(argv[1], "cli") && strcmp(argv[1], "api")))
        fail("usage: flow-driver cli|api INPUT PREFIX");
    const char *input = argv[2], *prefix = argv[3];
    char *flow = output_name(prefix, ".flow");
    char *report = output_name(prefix, ".diagnostic");
    if (stage2_same_file(input, flow) != STAGE2_FILE_DIFFERENT ||
        stage2_same_file(input, report) != STAGE2_FILE_DIFFERENT)
        fail("authority probe requires distinct input and output files");

    Stage2AuthorityContext context = {0};
    int status;
    if (strcmp(argv[1], "cli") == 0) {
        char *out = output_name(prefix, ".c");
        char *ir = output_name(prefix, ".ir");
        char *tokens = output_name(prefix, ".tokens");
        stage2_active_authority_context = &context;
        status = compile_file(input, out, ir, tokens);
        stage2_active_authority_context = NULL;
        free(out);
        free(ir);
        free(tokens);
    } else {
        char *source = read_file(input);
        Stage2AuthorityResult result;
        if (!stage2_compile_outcome(source, &context, &result))
            fail("stage2_compile_outcome failed");
        status = result.exit_class;
        if (result.diagnostic != NULL) puts(result.diagnostic);
        stage2_authority_result_destroy(&result);
        free(source);
    }

    const Stage2StructuredDiagnostic *d = &context.diagnostic;
    Buffer rows;
    buffer_init(&rows);
    buffer_format(&rows, "count|%u\nexit|%d\ncode|%s\nprimary|%" PRId64 "|%" PRId64 "\n",
        flow_count, status, d->present ? d->code : "-",
        d->has_byte_span ? d->start : -1, d->has_byte_span ? d->end : -1);
    for (unsigned i = 0; i < d->related_count; ++i) {
        const Stage2DiagnosticRelated *r = &d->related[i];
        buffer_format(&rows, "related|%" PRId64 "|%" PRId64 "|%s\n", r->start, r->end, r->label);
    }
    write_file(flow, flow_projection ? flow_projection : "");
    write_file(report, rows.data);
    free(rows.data);
    free(flow_projection);
    free(flow);
    free(report);
    return status;
}
