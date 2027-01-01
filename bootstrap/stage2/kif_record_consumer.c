/* One source-free, qualified projection from a generic record (#1275).
 * Included by kif_v1_tool.c after the tokenizer and the two v3 readers.
 * The source describes a request. Only checked KIF facts answer it. */

typedef struct {
    const Module *module;
    size_t pos;
} ProjectionParser;

typedef struct {
    KofunKifNominalQuery query;
    KofunKifNominalAnswer answer;
    char declaration[IDENTIFIER_LIMIT + 1u];
    char member[IDENTIFIER_LIMIT + 1u];
    uint8_t arguments[KOFUN_NOMINAL_ARITY][33];
    uint8_t expected[33];
} RecordProjection;

static bool projection_accept(ProjectionParser *parser, const char *text) {
    const Module *m = parser->module;
    if (parser->pos >= m->token_count ||
        !token_equals(m, &m->tokens[parser->pos], text)) return false;
    ++parser->pos;
    return true;
}

static bool projection_name(ProjectionParser *parser, char *name) {
    const Module *m = parser->module;
    if (parser->pos >= m->token_count) return false;
    const Token *token = &m->tokens[parser->pos];
    Slice raw = {(const uint8_t *)m->source + token->start, token->end - token->start};
    if (token->kind != TOKEN_IDENTIFIER || !identifier(raw) || text_is(raw, "_")) return false;
    memcpy(name, raw.bytes, raw.length); /* tokenizer enforces IDENTIFIER_LIMIT */
    name[raw.length] = '\0';
    ++parser->pos;
    return true;
}

/* Require one complete dotted path on this line. No scanning ahead to a
 * matching import in a different declaration or an unsupported body. */
static bool projection_path(ProjectionParser *parser, const char *keyword, char *path) {
    const Module *m = parser->module;
    size_t used = 0;
    if (!projection_accept(parser, keyword)) return false;
    for (;;) {
        char part[IDENTIFIER_LIMIT + 1u];
        if (parser->pos >= m->token_count || m->tokens[parser->pos].line_break_before ||
            !projection_name(parser, part)) return false;
        size_t length = strlen(part);
        if (used + (used != 0) + length > HOST_PATH_LIMIT) return false;
        if (used) path[used++] = '.';
        memcpy(path + used, part, length);
        used += length;
        if (parser->pos >= m->token_count) return false;
        if (m->tokens[parser->pos].line_break_before) break;
        if (!projection_accept(parser, ".")) return false;
    }
    path[used] = '\0';
    return true;
}

static bool projection_primitive(ProjectionParser *parser, uint8_t type[33]) {
    for (size_t i = 0; i < sizeof(kif_primitive_names) / sizeof(kif_primitive_names[0]); ++i) {
        if (!projection_accept(parser, kif_primitive_names[i])) continue;
        type[0] = PRIMITIVE;
        kif_primitive_id(i, type + 1);
        return true;
    }
    return false;
}

/* Both references have already been checked. Constructed fields carry
 * only the identity of the type in the provider. */
static const char *projection_type_name(const uint8_t *type) {
    if (type[0] != PRIMITIVE) return "a constructed type";
    for (size_t i = 0; i < sizeof(kif_primitive_names) / sizeof(kif_primitive_names[0]); ++i) {
        uint8_t id[32];
        kif_primitive_id(i, id);
        if (!memcmp(type + 1, id, 32)) return kif_primitive_names[i];
    }
    return "an unknown primitive";
}

static bool parse_projection(Program *program, const Module *module,
                             const char *dependency_path, RecordProjection *projection) {
    ProjectionParser p = {module, 0};
    char consumer[HOST_PATH_LIMIT + 1u], dependency[HOST_PATH_LIMIT + 1u];
    if (!projection_path(&p, "module", consumer) ||
        !projection_path(&p, "import", dependency) || projection_accept(&p, "import") ||
        strcmp(dependency, dependency_path) || !strcmp(consumer, dependency)) {
        set_error(program, "KIF-record-import", "expected one direct import of the supplied dependency");
        return false;
    }
    const char *last = strrchr(dependency, '.');
    const char *qualifier = last ? last + 1 : dependency;
    char function[IDENTIFIER_LIMIT + 1u], parameter[IDENTIFIER_LIMIT + 1u];
    if (!projection_accept(&p, "fn") || !projection_name(&p, function) ||
        !projection_accept(&p, "(") || !projection_accept(&p, "read") ||
        !projection_name(&p, parameter) || !projection_accept(&p, ":")) return false;
    if (!strcmp(function, qualifier) || !strcmp(parameter, qualifier) ||
        !projection_accept(&p, qualifier) || !projection_accept(&p, ".")) {
        set_error(program, "KIF-record-import", "expected the unshadowed direct import qualifier");
        return false;
    }

    KofunKifNominalQuery *query = &projection->query;
    query->shape = KOFUN_NOMINAL_RECORD;
    query->declaration = projection->declaration;
    query->member = projection->member;
    if (!projection_name(&p, projection->declaration) || !projection_accept(&p, "[")) return false;
    do {
        if (query->arity >= KOFUN_NOMINAL_ARITY ||
            !projection_primitive(&p, projection->arguments[query->arity])) {
            set_error(program, "KIF-record-consumer", "expected one or two arguments from Int, Bool, Text or Unit");
            return false;
        }
        uint8_t *type = projection->arguments[query->arity];
        query->arguments[query->arity++] = (KofunKifNominalRef){type, 33};
    } while (projection_accept(&p, ","));
    if (!projection_accept(&p, "]") || !projection_accept(&p, ")") ||
        !projection_accept(&p, "->")) return false;
    if (!projection_primitive(&p, projection->expected)) {
        set_error(program, "KIF-record-consumer", "expected a return type of Int, Bool, Text or Unit");
        return false;
    }
    if (!projection_accept(&p, "{") || !projection_accept(&p, "return") ||
        !projection_accept(&p, parameter) || !projection_accept(&p, ".") ||
        !projection_name(&p, projection->member) || !projection_accept(&p, "}")) {
        set_error(program, "KIF-record-consumer", "expected a direct field return from parameter %s", parameter);
        return false;
    }
    if (p.pos != module->token_count) {
        set_error(program, "KIF-record-consumer", "unexpected input after the projection function");
        return false;
    }
    return true;
}

static void projection_hex(FILE *output, const uint8_t *bytes, size_t length) {
    for (size_t i = 0; i < length; ++i) fprintf(output, "%02x", (unsigned)bytes[i]);
}

static void emit_record_projection(FILE *output, const void *context) {
    const RecordProjection *projection = context;
    const KofunKifNominalQuery *q = &projection->query;
    const KofunKifNominalAnswer *a = &projection->answer;
    fputs("kofun-kif-record-member/v1\ncompiled-interface|package=", output);
    projection_hex(output, q->provider_package, 32);
    fputs("|module=", output);
    projection_hex(output, q->provider_module, 32);
    fprintf(output, "|view=%s|digest=", a->package_internal ? "package-internal" : "public");
    projection_hex(output, a->semantic_digest, 32);
    fputs("\nrecord-field|declaration=", output);
    projection_hex(output, a->declaration_id, 32);
    fprintf(output, "|visibility=%s|binders=",
        a->visibility == KOFUN_KIF_VISIBILITY_PUBLIC ? "public" : "internal");
    for (size_t i = 0; i < a->arity; ++i) {
        if (i) fputc(',', output);
        projection_hex(output, a->binder_ids[i], 32);
    }
    fputs("|arguments=", output);
    for (size_t i = 0; i < a->arity; ++i) {
        if (i) fputc(',', output);
        projection_hex(output, q->arguments[i].bytes, q->arguments[i].length);
    }
    fputs("|instance=", output);
    projection_hex(output, a->instance_id, 32);
    fprintf(output, "|ordinal=%zu|type=", a->member_ordinal);
    projection_hex(output, a->type_bytes, a->type_length);
    fputs("|type-id=", output);
    projection_hex(output, a->type_id, 32);
    fputc('\n', output);
}

static bool resolve_record_projection(
    Program *program, const Module *module, const uint8_t *bytes, size_t length,
    const uint8_t consumer_package[32], const char *dependency,
    const char *provider_package, const char *provider_module, const char *output_path
) {
    RecordProjection projection = {0};
    KofunKifNominalQuery *query = &projection.query;
    memcpy(query->requesting_package, consumer_package, 32);
    if (!parse_identity(provider_package, query->provider_package) ||
        !parse_identity(provider_module, query->provider_module) ||
        zero_id(query->provider_package) || zero_id(query->provider_module) ||
        zero_id(consumer_package)) {
        set_error(program, "KIF-record-identity", "expected nonzero package and module IDs in lowercase hex");
        return false;
    }
    if (!parse_projection(program, module, dependency, &projection)) {
        set_error(program, "KIF-record-consumer", "expected one read parameter and a direct field return");
        return false;
    }
    KofunKifNominalAnswer *answer = &projection.answer;
    KofunKifNominalStatus status = kofun_kif_nominal_lookup(bytes, length, query, answer);
    if (status != KOFUN_NOMINAL_OK) {
        static const char *const codes[] = {
            "ok", "schema", "malformed", "digest", "provider", "noncanonical", "limit",
            "reference", "cycle", "visibility", "not-found", "argument", "memory"
        };
        if (status == KOFUN_NOMINAL_NOT_FOUND || status == KOFUN_NOMINAL_ARGUMENT) {
            set_error(program, "KIF-record-lookup", "%s (requested %s.%s with %zu type argument%s)",
                codes[status], query->declaration, query->member, query->arity, query->arity == 1 ? "" : "s");
        } else {
            set_error(program, "KIF-record-lookup", "%s", codes[status]);
        }
        return false;
    }
    if (answer->type_length != sizeof(projection.expected) ||
        memcmp(answer->type_bytes, projection.expected, sizeof(projection.expected))) {
        set_error(program, "KIF-record-type",
            "field %s.%s is %s but the declared return type is %s",
            query->declaration, query->member, projection_type_name(answer->type_bytes),
            projection_type_name(projection.expected));
        return false;
    }
    if (kofun_file_destination(output_path) != 0) {
        set_error(program, "E2S68", "expected a new output path or a regular file");
        return false;
    }
    if (!publish_resolution(output_path, emit_record_projection, &projection)) {
        set_error(program, "E2S68",
            "cannot commit KIF record projection, check the output directory and temporary file name length");
        return false;
    }
    return true;
}
