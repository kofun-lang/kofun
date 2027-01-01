/* Shared by the qualified source and KIF resolvers after module_symbols.c.
 * The caller has consumed a complete import path. Only a same-line
 * "as name" may follow it. Never change the resolved target path. */
#ifndef KOFUN_MODULE_ALIAS_H
#define KOFUN_MODULE_ALIAS_H

static bool parse_module_alias(
    Program *program, const Module *module, size_t *cursor, const char *code, const Token **name
) {
    size_t current = *cursor;
    *name = NULL;
    if (current >= module->token_count || module->tokens[current].line_break_before) return true;
    static const char *const reserved[] = {
        "fn", "let", "mut", "own", "read", "edit", "take", "return",
        "if", "else", "for", "in", "while", "break", "continue", "match",
        "true", "false", "null", "law", "monad", "meta", "type", "as"
    };
    if (!token_equals(module, &module->tokens[current], "as")) {
        set_error(program, code,
            "malformed module alias in `%s` at bytes %zu..%zu; hint: use `import a.b as name`",
            module->logical_path, module->tokens[current].start, module->tokens[current].end);
        return false;
    }
    current += 1u;
    if (current >= module->token_count || module->tokens[current].line_break_before) {
        set_error(program, code,
            "module alias is missing after `as` in `%s` at bytes %zu..%zu; hint: add one identifier",
            module->logical_path, module->tokens[current - 1u].start,
            module->tokens[current - 1u].end);
        return false;
    }
    const Token *alias = &module->tokens[current];
    if (alias->kind != TOKEN_IDENTIFIER ||
        token_equals(module, alias, "_")) {
        set_error(program, code,
            "module alias must be one identifier in `%s` at bytes %zu..%zu; hint: use `import a.b as name`",
            module->logical_path, alias->start, alias->end);
        return false;
    }
    for (size_t i = 0; i < sizeof(reserved) / sizeof(*reserved); ++i) {
        if (!token_equals(module, alias, reserved[i])) continue;
        set_error(program, code,
            "module alias `%.*s` is a keyword in `%s` at bytes %zu..%zu; hint: choose a non-keyword identifier",
            (int)(alias->end - alias->start), module->source + alias->start,
            module->logical_path, alias->start, alias->end);
        return false;
    }
    current += 1u;
    if (current < module->token_count && !module->tokens[current].line_break_before) {
        set_error(program, code,
            "module alias must end after one identifier in `%s` at bytes %zu..%zu; hint: use `import a.b as name`",
            module->logical_path, module->tokens[current].start, module->tokens[current].end);
        return false;
    }
    *cursor = current;
    *name = alias;
    return true;
}

#endif
