/* Target-specific lowering of a checked scoped integer program. Shared slots
 * are accessed only after the lexical ownership checks in scoped_program.h.
 * Evaluate subexpressions into separate temporaries, so a C argument list
 * cannot reorder two joins or consume a result before its join succeeded. */
#ifndef KOFUN_SCOPED_C11_H
#define KOFUN_SCOPED_C11_H
#include "scoped_program.h"

static void scoped_emit_expr(Buffer *output, const ScopedProgram *program,
                             int node, int depth, bool worker) {
    const ScopedExpr *e = &program->exprs[node];
    switch (e->op) {
    case KSP_INT:
        buffer_format(output, "    v[%d] = %" PRId64 ";\n", depth, e->value);
        break;
    case KSP_LOCAL:
        buffer_format(output, "    v[%d] = slots[%d];\n", depth, e->id);
        break;
    case KSP_CANCELLED:
        buffer_format(output, "    v[%d] = kofun_par_cancel_requested(self);\n", depth);
        break;
    case KSP_JOIN:
        buffer_format(output, "    if (scoped_join(&frame, %d, &v[%d])) return 1;\n", e->id, depth);
        break;
    case KSP_ADD: case KSP_SUB: case KSP_MUL:
        scoped_emit_expr(output, program, e->left, depth, worker);
        scoped_emit_expr(output, program, e->right, depth + 1, worker);
        buffer_format(output, "    if (!scoped_%s(&v[%d], v[%d])) return %s;\n",
                      e->op == KSP_ADD ? "add" : e->op == KSP_SUB ? "sub" : "mul",
                      depth, depth + 1, worker
                          ? "kofun_par_task_panic(self, \"integer overflow\")"
                          : "scoped_finish(&frame, \"integer overflow\")");
        break;
    case KSP_EQ: case KSP_LT:
        scoped_emit_expr(output, program, e->left, depth, worker);
        scoped_emit_expr(output, program, e->right, depth + 1, worker);
        buffer_format(output, "    v[%d] = v[%d] %s v[%d];\n", depth, depth,
                      e->op == KSP_EQ ? "==" : "<", depth + 1);
        break;
    }
}

static void scoped_emit_body(Buffer *out, const ScopedProgram *program, int task) {
    bool worker = task >= 0;
    int first = worker ? program->tasks[task].first : program->first;
    if (worker) {
        buffer_format(out, "static KofunParOutcome task%d(KofunParTask *self, void *data) {\n", task);
        buffer_append(out, "    KofunTaskEnv *env = data;\n"
                           "    int64_t *slots = env->slots;\n"
                           "    (void)self;\n");
    } else {
        buffer_append(out, "int main(void) {\n"
                           "    KofunScopedFrame frame = {0};\n"
                           "    int64_t *slots = frame.slots;\n");
    }
    buffer_append(out, "    int64_t v[65];\n    (void)v;\n    (void)slots;\n");
    for (int i = first; i >= 0; i = program->stmts[i].next) {
        const ScopedStmt *s = &program->stmts[i];
        if (s->expr >= 0) scoped_emit_expr(out, program, s->expr, 0, worker);
        switch (s->kind) {
        case KSP_SET: buffer_format(out, "    slots[%d] = v[0];\n", s->id); break;
        case KSP_PRINT: buffer_append(out, "    printf(\"%\" PRId64 \"\\n\", v[0]);\n"); break;
        case KSP_EVAL: buffer_append(out, "    (void)v[0];\n"); break;
        case KSP_RETURN:
            buffer_append(out, worker ? "    env->result = v[0];\n    return KOFUN_PAR_SUCCESS;\n"
                                      : "    return (int)v[0];\n");
            break;
        case KSP_PANIC:
            buffer_append(out, "    return kofun_par_task_panic(self, \"");
            for (size_t j = 0; s->message[j]; ++j) {
                unsigned char c = (unsigned char)s->message[j];
                if (c == '?' || c == '\\' || c == '"') buffer_append(out, "\\");
                buffer_format(out, "%c", c);
            }
            buffer_append(out, "\");\n");
            break;
        case KSP_ENTER:
            buffer_format(out, "    if (scoped_status(kofun_par_scope_enter(&frame.scope, "
                          "kofun_par_default_workers(), %d, NULL, NULL))) return 1;\n", s->id);
            break;
        case KSP_SPAWN:
            buffer_format(out, "    if (scoped_spawn(&frame, %d, task%d)) return 1;\n", s->id, s->id);
            break;
        case KSP_CANCEL: buffer_append(out, "    kofun_par_scope_cancel(&frame.scope);\n"); break;
        case KSP_EXIT: buffer_append(out, "    if (scoped_finish(&frame, NULL)) return 1;\n"); break;
        }
    }
    buffer_append(out, "}\n");
}

/* NULL means that ordinary lowering still owns this source. */
static char *lower_scoped_program(const char *source) {
    if (strstr(source, "par") == NULL) return NULL;
    ScopedProgram *plan = malloc(sizeof(*plan));
    if (!plan) return lower_error("E2S154", "cannot allocate scoped plan", 0);
    int result = scoped_parse(source, plan);
    if (result <= 0) {
        /* The ordinary Stage 2 validator diagnoses malformed scope syntax
         * in implicit-Unit main functions before its profile refusal. */
        if (result == 0 || plan->implicit_main_result) {
            free(plan);
            return NULL;
        }
        /* A valid Fixed declaration can precede the unsupported capture.
         * Resolve the binding before reporting a narrower grammar error. */
        if (strstr(source, "Fixed")) {
            char *hir = build_scope_hir_analysis_mode(source, false, true);
            if (strncmp(hir, "error[", 6) != 0) {
                char *why = validate_fixed_value_positions(source, hir);
                if (*why) {
                    free(hir);
                    free(plan);
                    return why;
                }
                free(why);
            }
            free(hir);
        }
        /* The semantic producer consumes structured fields. Publish them
         * only after the Fixed diagnostic has had a chance to take priority. */
        stage2_diagnostic_set(plan->error_code, (int64_t)plan->error_start,
                              (int64_t)plan->error_end, true, plan->error);
        char *error = owned_text(plan->error);
        free(plan);
        return error;
    }
    Buffer output;
    buffer_init(&output);
    buffer_append(&output, "#define _POSIX_C_SOURCE 200809L\n#include \"scoped_execution.h\"\n");
    for (int i = 0; i < plan->task_count; ++i) scoped_emit_body(&output, plan, i);
    scoped_emit_body(&output, plan, -1);
    free(plan);
    return output.data;
}
#endif
