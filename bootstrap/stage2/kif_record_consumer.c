/* Source-free qualified record fields and generic calls (#1275).
 * Included by kif_v1_tool.c after the tokenizer and both v3 readers.
 * One request owns a checked provider until its answer is published. */

typedef struct {
    const Module *module;
    size_t pos;
} ProjectionParser;

typedef struct {
    KofunKifNominalQuery query;
    char declaration[IDENTIFIER_LIMIT + 1u];
    uint8_t arguments[KOFUN_NOMINAL_ARITY][REF];
    uint8_t parameter[REF], expected[REF];
    char fields[KOFUN_FUNCTION_VALUES][IDENTIFIER_LIMIT + 1u];

    /* A direct field return has no callee. A primitive parameter has
     * no record declaration. Both use the same checked binding. */
    char callee[IDENTIFIER_LIMIT + 1u];
    KofunKifFunctionCall call;
    uint8_t types[KOFUN_FUNCTION_ARITY][REF];
    uint8_t actuals[KOFUN_FUNCTION_VALUES][REF];
    size_t ordinals[KOFUN_FUNCTION_VALUES];
    KofunKifFunctionAnswer function;
    KifGenericModule *provider;
} GenericConsumer;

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

/* A module header ends at the line break. Only an import can have a
 * same-line alias after the full dependency path. */
static bool projection_path(Program *program, ProjectionParser *parser, const char *keyword,
                            char *path, bool allow_alias) {
    const Module *m = parser->module;
    size_t used = 0;
    if (!projection_accept(parser, keyword)) return false;
    for (;;) {
        char part[IDENTIFIER_LIMIT + 1u];
        if (parser->pos >= m->token_count || m->tokens[parser->pos].line_break_before ||
            !projection_name(parser, part)) return false;
        size_t length = strlen(part);
        if (used + (used != 0) + length > HOST_PATH_LIMIT) {
            set_error(program, "KIF-v3-import", "%s path exceeds %u bytes including dots",
                keyword, HOST_PATH_LIMIT);
            return false;
        }
        if (used) path[used++] = '.';
        memcpy(path + used, part, length);
        used += length;
        if (parser->pos >= m->token_count) return false;
        const Token *next = &m->tokens[parser->pos];
        if (next->line_break_before || (allow_alias && token_equals(m, next, "as"))) break;
        if (!projection_accept(parser, ".")) return false;
    }
    path[used] = '\0';
    return true;
}

static bool projection_primitive(ProjectionParser *parser, uint8_t type[REF]) {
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

static bool projection_types(ProjectionParser *p, Program *call_program, uint8_t storage[][REF],
        Slice refs[], size_t *count, size_t limit) {
    do {
        if (*count && projection_accept(p, "]")) {
            if (call_program) set_error(call_program, "KIF-call-consumer",
                "remove the trailing comma after type argument %zu", *count);
            return false;
        }
        if (*count == limit) return false;
        if (!projection_primitive(p, storage[*count])) {
            if (call_program) set_error(call_program, "KIF-call-consumer",
                "type argument %zu must be Int, Bool or Text", *count + 1);
            return false;
        }
        refs[*count] = (Slice){storage[*count], REF};
        ++*count;
    } while (projection_accept(p, ","));
    return projection_accept(p, "]");
}

static bool parse_parameter(Program *program, ProjectionParser *p, GenericConsumer *consumer,
                             const char *qualifier) {
    size_t start = p->pos;
    if (!projection_accept(p, qualifier) || !projection_accept(p, ".")) {
        p->pos = start;
        if (projection_primitive(p, consumer->parameter)) return true;
        set_error(program, "KIF-v3-import", "expected a primitive or a record qualified by %s", qualifier);
        return false;
    }
    KofunKifNominalQuery *q = &consumer->query;
    q->shape = KOFUN_NOMINAL_RECORD;
    q->declaration = consumer->declaration;
    if (!projection_name(p, consumer->declaration) || !projection_accept(p, "[")) return false;
    if (!projection_types(p, NULL, consumer->arguments, q->arguments, &q->arity, KOFUN_NOMINAL_ARITY)) {
        set_error(program, "KIF-v3-consumer", "expected one or two arguments from Int, Bool, Text or Unit");
        return false;
    }
    return true;
}

static bool parse_call(Program *program, ProjectionParser *p, GenericConsumer *consumer,
                       const char *parameter) {
    KofunKifFunctionCall *call = &consumer->call;
    if (!projection_accept(p, ".") || !projection_name(p, consumer->callee) ||
        !projection_accept(p, "[")) {
        set_error(program, "KIF-call-consumer", "expected a qualified function with explicit type arguments");
        return false;
    }
    if (strlen(consumer->callee) > FUNCTION_NAME_BYTES) {
        set_error(program, "KIF-call-consumer", "expected a function name of at most %d bytes", FUNCTION_NAME_BYTES);
        return false;
    }
    if (!projection_types(p, program, consumer->types, call->types, &call->arity, KOFUN_FUNCTION_ARITY) ||
        !projection_accept(p, "(")) {
        set_error(program, "KIF-call-consumer", "expected one or two explicit type arguments before the call");
        return false;
    }
    do {
        size_t i = call->count;
        if (i && projection_accept(p, ")")) {
            set_error(program, "KIF-call-consumer", "remove the trailing comma after argument %zu", i);
            return false;
        }
        if (i == KOFUN_FUNCTION_VALUES) {
            set_error(program, "KIF-call-consumer", "expected at most eight value arguments");
            return false;
        }
        bool field = consumer->query.declaration != NULL;
        if (!projection_accept(p, parameter) ||
            (field && (!projection_accept(p, ".") || !projection_name(p, consumer->fields[i])))) {
            set_error(program, "KIF-call-consumer", "expected %s %s at argument %zu",
                field ? "a direct field of" : "parameter", parameter, i + 1);
            return false;
        }
        /* Every actual originates from the same read parameter. */
        call->borrowed |= 1u << i;
        ++call->count;
    } while (projection_accept(p, ","));
    if (!projection_accept(p, ")") || !projection_accept(p, "}")) {
        set_error(program, "KIF-call-consumer", "expected the end of the direct call and function");
        return false;
    }
    return true;
}

static bool parse_projection(Program *program, const Module *module,
                             const char *dependency_path, GenericConsumer *consumer) {
    ProjectionParser p = {module, 0};
    char path[HOST_PATH_LIMIT + 1u], dependency[HOST_PATH_LIMIT + 1u];
    if (!projection_path(program, &p, "module", path, false)) {
        set_error(program, "KIF-v3-import", "expected a module declaration on its own line");
        return false;
    }
    if (!projection_path(program, &p, "import", dependency, true) || !strcmp(path, dependency)) {
        set_error(program, "KIF-v3-import", "expected one direct import of the supplied dependency");
        return false;
    }
    if (strcmp(dependency, dependency_path)) {
        set_error(program, "KIF-v3-import", "expected DEPENDENCY_PATH to match the imported path %s", dependency);
        return false;
    }
    const Token *alias;
    if (!parse_module_alias(program, module, &p.pos, "KIF-v3-import", &alias)) return false;
    if (projection_accept(&p, "import") || projection_accept(&p, "as")) {
        set_error(program, "KIF-v3-import", "expected one import with its optional alias on the same line");
        return false;
    }
    /* Bind exactly one qualifier. Only the original path and trusted IDs
     * identify the provider, regardless of how it is spelled in this file. */
    const char *last = strrchr(dependency, '.');
    const char *qualifier = last ? last + 1 : dependency;
    char local[IDENTIFIER_LIMIT + 1u];
    if (alias) {
        if (!copy_identifier(program, module, alias, local)) return false;
        qualifier = local;
    }
    char function[IDENTIFIER_LIMIT + 1u], parameter[IDENTIFIER_LIMIT + 1u];
    if (!projection_accept(&p, "fn") || !projection_name(&p, function) ||
        !projection_accept(&p, "(") || !projection_accept(&p, "read") ||
        !projection_name(&p, parameter) || !projection_accept(&p, ":")) {
        set_error(program, "KIF-v3-consumer", "expected one private function with a single read parameter");
        return false;
    }
    if (!strcmp(function, qualifier) || !strcmp(parameter, qualifier)) {
        set_error(program, "KIF-v3-import", "import qualifier %s conflicts with the function or parameter name", qualifier);
        return false;
    }
    if (!parse_parameter(program, &p, consumer, qualifier) ||
        !projection_accept(&p, ")") || !projection_accept(&p, "->")) return false;
    if (!projection_primitive(&p, consumer->expected)) {
        set_error(program, "KIF-v3-consumer", "expected a return type of Int, Bool, Text or Unit");
        return false;
    }
    if (!projection_accept(&p, "{") || !projection_accept(&p, "return")) return false;
    if (projection_accept(&p, qualifier)) {
        if (!parse_call(program, &p, consumer, parameter)) return false;
    } else if (!consumer->query.declaration) {
        set_error(program, "KIF-v3-consumer", "expected a qualified call via %s", qualifier);
        return false;
    } else if (!projection_accept(&p, parameter) || !projection_accept(&p, ".") ||
               !projection_name(&p, consumer->fields[0]) || !projection_accept(&p, "}")) {
        set_error(program, "KIF-v3-consumer", "expected a field of %s or a qualified call via %s",
            parameter, qualifier);
        return false;
    }
    if (p.pos != module->token_count) {
        set_error(program, consumer->call.count ? "KIF-call-consumer" : "KIF-v3-consumer",
            "unexpected input after the consumer function");
        return false;
    }
    return true;
}

static void projection_hex(FILE *output, const uint8_t *bytes, size_t length) {
    for (size_t i = 0; i < length; ++i) fprintf(output, "%02x", (unsigned)bytes[i]);
}

static void emit_instance(FILE *output, const char *kind, const uint8_t declaration[32],
        KofunKifVisibility visibility, size_t arity, const uint8_t binders[][32],
        const Slice arguments[], const uint8_t instance[32]) {
    fprintf(output, "\n%s|declaration=", kind);
    projection_hex(output, declaration, 32);
    fprintf(output, "|visibility=%s|binders=",
        visibility == KOFUN_KIF_VISIBILITY_PUBLIC ? "public" : "internal");
    for (size_t i = 0; i < arity; ++i) {
        if (i) fputc(',', output);
        projection_hex(output, binders[i], 32);
    }
    fputs("|arguments=", output);
    for (size_t i = 0; i < arity; ++i) {
        if (i) fputc(',', output);
        projection_hex(output, arguments[i].bytes, arguments[i].length);
    }
    fputs("|instance=", output);
    projection_hex(output, instance, 32);
}

static void emit_call(FILE *output, const GenericConsumer *consumer) {
    const KofunKifFunctionAnswer *a = &consumer->function;
    emit_instance(output, "generic-call", a->declaration_id, a->visibility,
        a->arity, a->binder_ids, consumer->call.types, a->instance_id);
    fputs("|template=", output);
    projection_hex(output, a->template_id, 32);
    fputs("|body=", output);
    projection_hex(output, a->body_digest, 32);
    for (size_t i = 0; i < a->count; ++i) {
        static const char *const modes[] = {[PLAIN] = "plain", [READ] = "read", [TAKE] = "take"};
        fprintf(output, "\nargument|index=%zu|source=", i);
        if (consumer->query.declaration) fprintf(output, "field|ordinal=%zu", consumer->ordinals[i]);
        else fputs("parameter", output);
        fprintf(output, "|mode=%s|type=", modes[a->modes[i]]);
        projection_hex(output, a->parameters[i], REF);
    }
    fprintf(output, "\nreturn|slot=%zu|type=", a->result_slot);
    projection_hex(output, a->result, REF);
    fputs("|type-id=", output);
    projection_hex(output, a->result + 1, 32);
    fprintf(output, "|layout-inputs=%u|cleanup-inputs=%u|text=%u|taken=%u|cleanup=%u\n",
        a->layout_inputs, a->cleanup_inputs, a->text, a->taken, a->cleanup);
}

static void emit_projection(FILE *output, const void *context) {
    const GenericConsumer *consumer = context;
    const KofunKifNominalQuery *q = &consumer->query;
    const KifGenericModule *m = consumer->provider;
    const KofunKifNominalAnswer *a = &m->result;
    bool call = consumer->call.count != 0;
    fputs(call ? "kofun-kif-generic-call/v1\n" : "kofun-kif-record-member/v1\n", output);
    fputs("compiled-interface|package=", output);
    projection_hex(output, q->provider_package, 32);
    fputs("|module=", output);
    projection_hex(output, m->module_id, 32);
    fprintf(output, "|view=%s|digest=", m->view == KOFUN_KIF_VISIBILITY_INTERNAL ? "package-internal" : "public");
    projection_hex(output, m->digest, 32);
    if (q->declaration) {
        emit_instance(output, call ? "record-receiver" : "record-field", a->declaration_id,
            a->visibility, a->arity, a->binder_ids, q->arguments, a->instance_id);
    }
    if (call) {
        emit_call(output, consumer);
        return;
    }
    fprintf(output, "|ordinal=%zu|type=", a->member_ordinal);
    projection_hex(output, a->type_bytes, a->type_length);
    fputs("|type-id=", output);
    projection_hex(output, a->type_id, 32);
    fputc('\n', output);
}

static const char *lookup_reason(Status status) {
    static const char *const codes[] = {
        "ok", "schema", "malformed", "digest", "provider", "noncanonical", "limit",
        "reference", "cycle", "visibility", "not-found", "argument", "memory"
    };
    return codes[status];
}

static bool check_field(Program *program, GenericConsumer *consumer, size_t i) {
    KofunKifNominalQuery *query = &consumer->query;
    query->member = consumer->fields[i];
    Status status = resolve_member(consumer->provider, query);
    if (status == KOFUN_NOMINAL_OK) return true;
    if (status == KOFUN_NOMINAL_NOT_FOUND || status == KOFUN_NOMINAL_ARGUMENT) {
        set_error(program, "KIF-record-lookup", "%s (requested %s.%s with %zu type argument%s)",
            lookup_reason(status), query->declaration, query->member, query->arity, query->arity == 1 ? "" : "s");
    } else {
        set_error(program, "KIF-record-lookup", "%s", lookup_reason(status));
    }
    return false;
}

static bool check_return(Program *program, GenericConsumer *consumer) {
    if (!check_field(program, consumer, 0)) return false;
    const KofunKifNominalAnswer *answer = &consumer->provider->result;
    if (answer->type_length != REF || memcmp(answer->type_bytes, consumer->expected, REF)) {
        set_error(program, "KIF-record-type",
            "field %s.%s is %s but the declared return type is %s",
            consumer->declaration, consumer->fields[0], projection_type_name(answer->type_bytes),
            projection_type_name(consumer->expected));
        return false;
    }
    return true;
}

static bool check_call(Program *program, GenericConsumer *consumer) {
    KifGenericModule *m = consumer->provider;
    KofunKifFunctionCall *call = &consumer->call;
    Function target = {0};
    Status status = resolve_function(m, consumer->callee, &target);
    if (status) {
        set_error(program, "KIF-call-lookup", "%s (requested function %s)", lookup_reason(status), consumer->callee);
        return false;
    }
    if (call->arity != target.arity || call->count != target.count) {
        set_error(program, "KIF-call-argument",
            "function '%s' expects %u type and %u value arguments, received %zu and %zu",
            consumer->callee, target.arity, target.count, call->arity, call->count);
        return false;
    }
    for (size_t i = 0; i < call->arity; ++i) {
        if (primitive(&m->index, call->types[i].bytes) < 0) {
            set_error(program, "KIF-call-argument", "type argument %zu must be Int, Bool or Text", i + 1);
            return false;
        }
    }

    /* Get actual types from the consumer, independently of the signature.
     * Member lookup reuses m->result, so retain each field before the next
     * lookup. The receiver identity is common to every projected field. */
    for (size_t i = 0; i < call->count; ++i) {
        Slice actual = {consumer->parameter, REF};
        if (consumer->query.declaration) {
            if (!check_field(program, consumer, i)) return false;
            actual = (Slice){m->result.type_bytes, m->result.type_length};
            consumer->ordinals[i] = m->result.member_ordinal;
        }
        if (actual.length != REF || primitive(&m->index, actual.bytes) < 0) {
            set_error(program, "KIF-call-argument", "value argument %zu must be Int, Bool or Text", i + 1);
            return false;
        }
        memcpy(consumer->actuals[i], actual.bytes, REF);
        call->values[i] = (Slice){consumer->actuals[i], REF};
    }
    CallMismatch mismatch = {0};
    status = specialize(&m->index, &target, call, &consumer->function, &mismatch);
    if (status) {
        if (mismatch.expected) {
            set_error(program, "KIF-call-argument",
                "function '%s', argument %zu (index %zu) is %s but the parameter expects %s",
                consumer->callee, mismatch.argument, mismatch.argument - 1,
                projection_type_name(call->values[mismatch.argument - 1].bytes),
                projection_type_name(mismatch.expected));
        } else if (mismatch.argument) {
            set_error(program, "KIF-call-argument",
                "function '%s', argument %zu (index %zu) cannot pass borrowed Text to take",
                consumer->callee, mismatch.argument, mismatch.argument - 1);
        } else {
            set_error(program, "KIF-call-lookup", "%s", lookup_reason(status));
        }
        return false;
    }
    if (memcmp(consumer->function.result, consumer->expected, REF)) {
        set_error(program, "KIF-call-type", "function '%s' returns %s but the declared return type is %s",
            consumer->callee, projection_type_name(consumer->function.result), projection_type_name(consumer->expected));
        return false;
    }
    return true;
}

static bool resolve_generic_consumer(
    Program *program, const Module *module, const uint8_t *bytes, size_t length,
    const uint8_t consumer_package[32], const char *dependency,
    const char *provider_package, const char *provider_module, const char *output_path
) {
    GenericConsumer consumer = {0};
    KofunKifNominalQuery *q = &consumer.query;
    if (!parse_projection(program, module, dependency, &consumer)) {
        set_error(program, "KIF-v3-consumer", "expected a direct field return or qualified generic call");
        return false;
    }
    bool call = consumer.call.count != 0;
    const char *identity_error = call ? "KIF-call-identity" : "KIF-record-identity";
    memcpy(q->requesting_package, consumer_package, 32);
    if (zero_id(consumer_package)) {
        set_error(program, identity_error, "expected a nonzero consumer package ID");
        return false;
    }
    if (!parse_identity(provider_package, q->provider_package) || zero_id(q->provider_package)) {
        set_error(program, identity_error, "expected a nonzero provider package ID (64 lowercase hex digits)");
        return false;
    }
    if (!parse_identity(provider_module, q->provider_module) || zero_id(q->provider_module)) {
        set_error(program, identity_error, "expected a nonzero provider module ID (64 lowercase hex digits)");
        return false;
    }
    KifProviderMismatch mismatch = {0};
    Status status = kif_generic_open((Slice){bytes, length}, q->provider_package,
        q->provider_module, q->requesting_package, &consumer.provider, &mismatch);
    if (status) {
        const char *code = call ? "KIF-call-lookup" : "KIF-record-lookup";
        if (status == KOFUN_NOMINAL_PROVIDER) {
            const char *which = mismatch.package && mismatch.module ? "package and module IDs" :
                mismatch.package ? "package ID" : "module ID";
            set_error(program, code, "provider (check %s against the resolved dependency)", which);
        } else {
            set_error(program, code, "%s", lookup_reason(status));
        }
        return false;
    }
    bool ok = call ? check_call(program, &consumer) : check_return(program, &consumer);
    if (ok && kofun_file_destination(output_path) != 0) {
        set_error(program, "E2S68", "expected a new output path or a regular file");
        ok = false;
    }
    if (ok && !publish_resolution(output_path, emit_projection, &consumer)) {
        set_error(program, "E2S68",
            "cannot commit KIF answer, check the output directory and temporary file name length");
        ok = false;
    }
    kif_generic_close(consumer.provider);
    return ok;
}
