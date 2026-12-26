/* Bounded, target-independent source plan for RFC-0003. All indexes refer to
 * this program. -1 denotes no expression or no statement. No host addresses
 * or runtime schedule enter this representation. */
#ifndef KOFUN_SCOPED_PROGRAM_H
#define KOFUN_SCOPED_PROGRAM_H
#include <stddef.h>
#include <stdint.h>

enum { KSP_TASKS = 64, KSP_SLOTS = 256, KSP_NODES = 2048, KSP_STMTS = 512,
       KSP_RECORDS = 64, KSP_FIELDS = 64 };
typedef enum {
    KSP_INT, KSP_LOCAL, KSP_ADD, KSP_SUB, KSP_MUL, KSP_EQ, KSP_LT,
    KSP_JOIN, KSP_CANCELLED
} ScopedOp;
typedef struct {
    ScopedOp op;
    int left, right; /* node indexes for binary operators */
    int id; /* slot for LOCAL, task for JOIN */
    int64_t value; /* INT */
} ScopedExpr;
typedef enum {
    KSP_SET, KSP_PRINT, KSP_SPAWN, KSP_EVAL, KSP_PANIC, KSP_CANCEL,
    KSP_RETURN, KSP_ENTER, KSP_EXIT
} ScopedKind;
typedef struct {
    ScopedKind kind;
    int id; /* slot for SET, task for SPAWN */
    int expr; /* SET, PRINT, EVAL, RETURN */
    int next;
    char message[128]; /* PANIC */
} ScopedStmt;
typedef struct {
    char name[64];
    int first; /* first statement */
    unsigned char access[KSP_SLOTS]; /* 0 none, 1 read, 2 edit, 3 take */
} ScopedTask;
typedef struct {
    int first; /* first parent statement */
    int slot_count, task_count, expr_count, stmt_count;
    ScopedExpr exprs[KSP_NODES];
    ScopedStmt stmts[KSP_STMTS];
    ScopedTask tasks[KSP_TASKS];
    char error_code[16];
    char error[512]; /* complete "error[E2S...]: ... at byte N", no newline */
    size_t error_start, error_end;
    int implicit_main_result;
} ScopedProgram;

/* 0 other source, 1 checked plan, -1 diagnostic. Caller owns the program. */
static int scoped_parse(const char *source, ScopedProgram *out);

#include <stdio.h>
#include <string.h>

typedef struct {
    char name[64];
    int mode, update;
    ScopedOp op;
    int64_t operand;
} KspFunction;

/* A flat record owns a consecutive run of integer slots. Field labels
 * resolve to declaration ordinals, not constructor argument positions.
 * Keep the declaration tokens in the input until a binding is built. */
typedef struct {
    char name[64];
    int count;
    const char *fields[KSP_FIELDS];
} KspRecord;

typedef struct {
    const char *source, *at, *end, *statement, *scope_at;
    int parent_actions;
    ScopedProgram *program;
    char scope[64], slots[KSP_SLOTS][64], fields[KSP_SLOTS][64];
    unsigned char mut[KSP_SLOTS], moved[KSP_SLOTS], live[KSP_TASKS], unit[KSP_TASKS];
    KspFunction functions[64];
    KspRecord records[KSP_RECORDS];
    int record_count;
    int function_count, scope_base, task_base, task, tail, depth;
} KspParser;

static int ksp_letter(char c) {
    return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}
static int ksp_digit(char c) { return c >= '0' && c <= '9'; }

/* Only a token followed by a bar selects this profile. In particular, ordinary
 * programs containing a comment or a string with the example are unchanged. */
static void ksp_scan(KspParser *p, const char *s) {
    for (;;) {
        while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') ++s;
        if (*s != '#') break;
        while (*s && *s != '\n') ++s;
    }
    p->at = s;
    if (ksp_letter(*s)) {
        do ++s; while (ksp_letter(*s) || ksp_digit(*s));
    } else if (ksp_digit(*s)) {
        do ++s; while (ksp_digit(*s));
    } else if (*s == '"') {
        ++s;
        while (*s && *s != '"') {
            if (*s == '\\' && s[1]) ++s;
            ++s;
        }
        if (*s) ++s;
    } else if (*s) {
        if ((*s == '=' && (s[1] == '=' || s[1] == '>')) ||
            (*s == '-' && s[1] == '>')) ++s;
        ++s;
    }
    p->end = s;
}

static int ksp_is(KspParser *p, const char *word) {
    size_t n = (size_t)(p->end - p->at);
    return n == strlen(word) && memcmp(p->at, word, n) == 0;
}
static int ksp_eat(KspParser *p, const char *word) {
    if (!ksp_is(p, word)) return 0;
    ksp_scan(p, p->end);
    return 1;
}
static int ksp_error(KspParser *p, int code, const char *why) {
    ScopedProgram *out = p->program;
    if (!out->error[0]) {
        out->error_start = (size_t)(p->at - p->source);
        out->error_end = (size_t)(p->end - p->source);
        snprintf(out->error_code, sizeof(out->error_code), "E2S%d", code);
        snprintf(out->error, sizeof(out->error), "error[%s]: %s at byte %zu",
                 out->error_code, why, out->error_start);
    }
    return -1;
}
static int ksp_need(KspParser *p, const char *word) {
    if (ksp_eat(p, word)) return 1;
    char reason[128];
    snprintf(reason, sizeof(reason), "expected '%s' in scoped program", word);
    ksp_error(p, 154, reason);
    return 0;
}
static int ksp_name(KspParser *p, char name[64]) {
    static const char *const keywords[] = {
        "fn", "let", "mut", "return", "if", "else", "while", "for", "in",
        "break", "continue", "true", "false", "match", "type", "par"
    };
    size_t n = (size_t)(p->end - p->at);
    if (!ksp_letter(*p->at) || n >= 64)
        return ksp_error(p, 154, "expected a bounded identifier");
    for (size_t i = 0; i < sizeof(keywords) / sizeof(*keywords); ++i)
        if (ksp_is(p, keywords[i])) return ksp_error(p, 154, "expected a bounded identifier");
    memcpy(name, p->at, n);
    name[n] = 0;
    ksp_scan(p, p->end);
    return 0;
}
static int64_t ksp_number(KspParser *p) {
    int64_t v = 0;
    if (!ksp_digit(*p->at)) return ksp_error(p, 154, "expected an integer");
    for (const char *s = p->at; s < p->end; ++s) {
        int d = *s - '0';
        if (v > (INT64_MAX - d) / 10) return ksp_error(p, 154, "integer exceeds Int");
        v = v * 10 + d;
    }
    ksp_scan(p, p->end);
    return v;
}
static int ksp_node(KspParser *p, ScopedOp op, int a, int b, int id, int64_t v) {
    ScopedProgram *out = p->program;
    if (out->expr_count == KSP_NODES) return ksp_error(p, 154, "too many scoped expressions");
    int n = out->expr_count++;
    out->exprs[n] = (ScopedExpr){op, a, b, id, v};
    return n;
}
static int ksp_stmt(KspParser *p, ScopedKind kind, int id, int expr) {
    ScopedProgram *out = p->program;
    if (out->stmt_count == KSP_STMTS) return ksp_error(p, 154, "too many scoped statements");
    int n = out->stmt_count++;
    out->stmts[n] = (ScopedStmt){kind, id, expr, -1, ""};
    if (p->tail >= 0) out->stmts[p->tail].next = n;
    else if (p->task >= 0) out->tasks[p->task].first = n;
    else out->first = n;
    p->tail = n;
    return n;
}

static int ksp_slot(KspParser *p, const char *name) {
    for (int i = 0; i < p->program->slot_count; ++i)
        if (!strcmp(name, p->slots[i])) return i;
    return -1;
}
static int ksp_handle(KspParser *p, const char *name) {
    for (int i = p->program->task_count - 1; i >= 0; --i)
        if (!strcmp(name, p->program->tasks[i].name)) return i;
    return -1;
}
static int ksp_fresh(KspParser *p, const char *name) {
    if (!strcmp(name, p->scope) || ksp_slot(p, name) >= 0 ||
        (p->scope[0] && ksp_handle(p, name) >= p->task_base))
        return ksp_error(p, 188, "duplicate binding in scoped program");
    return 0;
}

static KspRecord *ksp_record(KspParser *p) {
    for (int i = 0; i < p->record_count; ++i)
        if (ksp_is(p, p->records[i].name)) return &p->records[i];
    return NULL;
}

static int ksp_ordinal(const KspRecord *record, const char *name) {
    size_t n = strlen(name);
    for (int i = 0; i < record->count; ++i) {
        const char *field = record->fields[i];
        if (!strncmp(field, name, n) && !ksp_letter(field[n]) && !ksp_digit(field[n]))
            return i;
    }
    return -1;
}

static int ksp_declare_record(KspParser *p) {
    /* The direct ELF frontend does not run the general declaration pass.
     * Keep its nominal names in step with reserved_type_name. */
    static const char *const reserved[] = {
        "Int", "Bool", "Float", "Unit", "Text", "List", "Bytes", "Fixed",
        "DecimalError", "_", "RootAuthority", "EnvironmentAuthority", "EnvironmentKey"
    };
    if (p->record_count == KSP_RECORDS)
        return ksp_error(p, 154, "too many scoped record types");
    for (size_t i = 0; i < sizeof(reserved) / sizeof(*reserved); ++i)
        if (ksp_is(p, reserved[i])) return ksp_error(p, 154, "invalid scoped record type");
    if (ksp_record(p)) return ksp_error(p, 154, "invalid scoped record type");
    for (int i = 0; i < p->function_count; ++i)
        if (ksp_is(p, p->functions[i].name))
            return ksp_error(p, 154, "scoped constructor conflicts with a function");
    KspRecord *record = &p->records[p->record_count++];
    if (ksp_name(p, record->name) < 0 || !ksp_need(p, "=") || !ksp_need(p, "{")) return -1;
    do {
        const char *label = p->at;
        char name[64];
        if (record->count == KSP_FIELDS)
            return ksp_error(p, 154, "too many scoped record fields");
        if (ksp_name(p, name) < 0) return -1;
        if (ksp_ordinal(record, name) >= 0) {
            ksp_scan(p, label);
            return ksp_error(p, 154, "duplicate scoped record field");
        }
        record->fields[record->count++] = label;
        if (!ksp_need(p, ":") || !ksp_need(p, "Int")) return -1;
    } while (ksp_eat(p, ","));
    return ksp_need(p, "}") ? 0 : -1;
}

/* Lexical liveness, never thread completion, decides which accesses overlap.
 * A take consumes the parent place even if a later join succeeds. */
static int ksp_access(KspParser *p, int slot, int mode) {
    if (slot < 0) return ksp_error(p, 154, "unresolved scoped integer binding");
    /* Count parent accesses, including multiple operands in one statement.
     * Task captures and accesses outside the scope have separate lifetimes. */
    if (p->scope[0] && p->task < 0 && ++p->parent_actions > 256) {
        ksp_scan(p, p->scope_at);
        return ksp_error(p, 188, "a par has more than 256 parent actions");
    }
    if (p->moved[slot]) return ksp_error(p, 186, "use of a transferred place");
    if (mode == 2 && !p->mut[slot]) return ksp_error(p, 188, "edit requires a mutable binding");
    for (int i = p->task_base; i < p->program->task_count; ++i) {
        int other = p->program->tasks[i].access[slot];
        if (p->live[i] && i != p->task && other && (other != 1 || mode != 1)) {
            const char *modes[] = {"", "read", "edit", "take"};
            char reason[352], actor[96] = "parent";
            if (p->task >= 0) snprintf(actor, sizeof(actor), "task %s", p->program->tasks[p->task].name);
            snprintf(reason, sizeof(reason), "%s %s conflicts with task %s %s on %s%s%s",
                     actor, modes[mode], p->program->tasks[i].name, modes[other],
                     p->slots[slot], p->fields[slot][0] ? "." : "", p->fields[slot]);
            return ksp_error(p, p->task < 0 ? 185 : 183, reason);
        }
    }
    if (p->task >= 0) {
        unsigned char *access = &p->program->tasks[p->task].access[slot];
        if (mode > *access) *access = (unsigned char)mode;
    }
    if (mode == 3) p->moved[slot] = 1;
    return slot;
}

/* A whole-record read overlaps every field. Report the first live conflict
 * before declining the unsupported aggregate value. */
static int ksp_whole_read(KspParser *p, int first, const char *start) {
    ksp_scan(p, start);
    for (int i = first; i < p->program->slot_count && !strcmp(p->slots[first], p->slots[i]); ++i)
        if (ksp_access(p, i, 1) < 0) return -1;
    return ksp_error(p, 154, "whole scoped record is not an Int");
}

/* The caller has consumed the binding name. Only a field, never the first
 * slot of an aggregate by accident, can reach a scalar operation. */
static int ksp_project(KspParser *p, int first, const char *start) {
    if (!ksp_eat(p, ".")) return ksp_whole_read(p, first, start);
    const char *label = p->at;
    char name[64];
    if (ksp_name(p, name) < 0) return -1;
    if (ksp_is(p, "(")) return ksp_error(p, 154, "scoped record field is not callable");
    for (int i = first; i < p->program->slot_count && !strcmp(p->slots[first], p->slots[i]); ++i)
        if (!strcmp(p->fields[i], name)) return i;
    ksp_scan(p, label);
    return ksp_error(p, 154, "unknown scoped record field");
}

static int ksp_field_access(KspParser *p, int slot, int mode, const char *start) {
    const char *after = p->at;
    ksp_scan(p, start);
    if (mode == 3) return ksp_error(p, 154, "cannot transfer a scoped record field");
    int result = ksp_access(p, slot, mode);
    ksp_scan(p, after);
    return result;
}

/* Resolve simple, explicit unary integer operations once. Other bodies must
 * be refused, including unused ones: skipping them could hide ill-typed code. */
static int ksp_function(KspParser *p, const char *name) {
    if (p->function_count == 64) return ksp_error(p, 154, "too many scoped functions");
    for (int i = 0; i < p->function_count; ++i)
        if (!strcmp(p->functions[i].name, name)) return ksp_error(p, 154, "duplicate scoped function");
    KspFunction *f = &p->functions[p->function_count++];
    strcpy(f->name, name);
    char arg[64];
    if (!ksp_need(p, "(")) return -1;
    f->mode = ksp_eat(p, "edit") ? 2 : ksp_eat(p, "take") ? 3 : 1;
    if (f->mode == 1) ksp_eat(p, "read");
    if (ksp_name(p, arg) < 0 || !ksp_need(p, ":") || !ksp_need(p, "Int") ||
        !ksp_need(p, ")")) return -1;
    f->update = !ksp_eat(p, "->");
    if (f->update && f->mode != 2) return ksp_error(p, 154, "expected an edit function");
    if ((!f->update && !ksp_need(p, "Int")) || !ksp_need(p, "{")) return -1;
    if (f->update) {
        if (!ksp_need(p, arg) || !ksp_need(p, "=")) return -1;
    } else if (!ksp_need(p, "return")) return -1;
    if (!ksp_need(p, arg)) return -1;
    if (!ksp_is(p, "}")) {
        f->op = ksp_eat(p, "+") ? KSP_ADD : ksp_eat(p, "-") ? KSP_SUB :
                ksp_eat(p, "*") ? KSP_MUL : KSP_INT;
        if (f->op == KSP_INT) return ksp_error(p, 154, "unsupported scoped function body");
        if ((f->operand = ksp_number(p)) < 0) return -1;
    } else f->op = KSP_LOCAL;
    return ksp_need(p, "}") ? 0 : -1;
}

static int ksp_expr(KspParser *p, int prec);

static int ksp_bind_record(KspParser *p, const char *name, const KspRecord *record) {
    int first = p->program->slot_count;
    if (record->count > KSP_SLOTS - first)
        return ksp_error(p, 154, "scoped binding limit is 256");
    ksp_scan(p, p->end);
    if (!ksp_need(p, "=")) return -1;
    if (!ksp_is(p, record->name)) {
        for (int i = 0; i < first; ++i) {
            if (!p->slots[i][0] || !p->fields[i][0] || !ksp_is(p, p->slots[i])) continue;
            const char *root = p->at;
            ksp_scan(p, p->end);
            int projection = ksp_is(p, ".");
            ksp_scan(p, root);
            if (!projection) return ksp_whole_read(p, i, root);
            break;
        }
    }
    if (!ksp_need(p, record->name) || !ksp_need(p, "(")) return -1;
    /* Each field gets exactly one initializer, evaluated in source order.
     * Publish the binding only after the last expression has been checked. */
    for (int i = 0; i < record->count; ++i) {
        if (i && !ksp_need(p, ",")) return -1;
        const char *label = p->at;
        char field[64];
        if (ksp_name(p, field) < 0) return -1;
        int ordinal = ksp_ordinal(record, field);
        int slot = first + ordinal;
        if (ordinal < 0 || p->fields[slot][0]) {
            ksp_scan(p, label);
            return ksp_error(p, 154, ordinal < 0 ? "unknown scoped record field" :
                             "duplicate scoped record field");
        }
        if (!ksp_need(p, ":")) return -1;
        int n = ksp_expr(p, 0);
        if (n < 0 || ksp_stmt(p, KSP_SET, slot, n) < 0) return -1;
        strcpy(p->slots[slot], name);
        strcpy(p->fields[slot], field);
        p->mut[slot] = 1;
    }
    if (!ksp_need(p, ")")) return -1;
    p->program->slot_count += record->count;
    return 0;
}

static int ksp_atom(KspParser *p) {
    if (ksp_eat(p, "(")) {
        int n = ksp_expr(p, 0);
        return n >= 0 && ksp_need(p, ")") ? n : -1;
    }
    if (ksp_digit(*p->at) || ksp_is(p, "-")) {
        int negative = ksp_eat(p, "-");
        int64_t v = ksp_number(p);
        return v < 0 ? -1 : ksp_node(p, KSP_INT, -1, -1, -1, negative ? -v : v);
    }
    const char *start = p->at;
    char name[64];
    if (ksp_name(p, name) < 0) return -1;
    if (!strcmp(name, p->scope)) return ksp_error(p, 187, "scope token may not escape");
    int id = ksp_slot(p, name);
    if (ksp_is(p, "(")) {
        /* The handle being initialized is not in scope in its own body. */
        int handle = ksp_handle(p, name);
        if (id >= 0) {
            ksp_scan(p, start);
            return ksp_error(p, 154, "scoped binding is not callable");
        }
        if (p->scope[0] && handle >= p->task_base && handle != p->task) {
            ksp_scan(p, start);
            return ksp_error(p, 187, "task handle cannot be called");
        }
    }
    if (id >= 0 && p->fields[id][0]) {
        int slot = ksp_project(p, id, start);
        if (slot < 0 || ksp_field_access(p, slot, 1, start) < 0) return -1;
        return ksp_node(p, KSP_LOCAL, -1, -1, slot, 0);
    }
    if (ksp_eat(p, ".")) {
        int id = ksp_handle(p, name);
        if (p->task >= 0 || !p->scope[0] || id < p->task_base)
            return ksp_error(p, 187, "task handle outside its owning scope");
        if (!ksp_eat(p, "join") || !p->live[id])
            return ksp_error(p, 188, "expected a live task handle for join");
        if (!ksp_need(p, "(") || !ksp_need(p, ")")) return -1;
        if (p->unit[id] && (p->statement != start || ksp_is(p, "+") ||
                            ksp_is(p, "-") || ksp_is(p, "*")))
            return ksp_error(p, 154, "a task without a result can only be joined as a statement");
        p->live[id] = 0;
        return ksp_node(p, KSP_JOIN, -1, -1, id, 0);
    }
    if (ksp_eat(p, "(")) {
        if (p->task >= 0 && !strcmp(name, "cancelled") && ksp_eat(p, ")"))
            return ksp_node(p, KSP_CANCELLED, -1, -1, -1, 0);
        for (int i = 0; i < p->function_count; ++i) {
            KspFunction *f = &p->functions[i];
            if (strcmp(name, f->name)) continue;
            char arg[64];
            const char *actual = p->at;
            int mode = ksp_eat(p, "read") ? 1 : ksp_eat(p, "edit") ? 2 : ksp_eat(p, "take") ? 3 : 0;
            if (mode && ksp_is(p, ".")) {
                ksp_scan(p, actual);
                mode = 0;
            }
            if (mode && mode != f->mode) return ksp_error(p, 188, "argument mode differs from declaration");
            const char *arg_start = p->at;
            if (ksp_name(p, arg) < 0) return -1;
            int slot = ksp_slot(p, arg);
            int projected = slot >= 0 && p->fields[slot][0];
            if (projected && mode) {
                ksp_scan(p, actual);
                return ksp_error(p, 154, "scoped field arguments use the declared mode");
            }
            if (projected && (slot = ksp_project(p, slot, arg_start)) < 0) return -1;
            const char *close = p->end;
            if (!ksp_need(p, ")")) return -1;
            if (slot < 0 && (!strcmp(arg, p->scope) || ksp_handle(p, arg) >= 0))
                return ksp_error(p, 187, "scope tokens and handles cannot be passed");
            if (projected) {
                if (ksp_field_access(p, slot, f->mode, arg_start) < 0) return -1;
            } else if (ksp_access(p, slot, f->mode) < 0) return -1;
            int n = ksp_node(p, KSP_LOCAL, -1, -1, slot, 0);
            if (n < 0) return -1;
            if (f->op != KSP_LOCAL) {
                int x = ksp_node(p, KSP_INT, -1, -1, -1, f->operand);
                if (x < 0) return -1;
                n = ksp_node(p, f->op, n, x, -1, 0);
            }
            if (f->update && n >= 0) {
                if (p->task < 0) return ksp_error(p, 154, "edit operation requires a task body");
                if (p->statement != start || ksp_is(p, "+") || ksp_is(p, "-") || ksp_is(p, "*"))
                    return ksp_error(p, 154, "edit operation is a statement, not an Int");
                if (projected && !ksp_is(p, "}") && !memchr(close, '\n', (size_t)(p->at - close)))
                    return ksp_error(p, 154, "expected end of scoped field edit");
                if (ksp_stmt(p, KSP_SET, slot, n) < 0) return -1;
                return ksp_node(p, KSP_INT, -1, -1, -1, 0);
            }
            return n;
        }
        return ksp_error(p, 154, "unsupported scoped call");
    }
    if (id < 0 && ksp_handle(p, name) >= 0) return ksp_error(p, 187, "task handle may not escape");
    if (ksp_access(p, id, 1) < 0) return -1;
    return ksp_node(p, KSP_LOCAL, -1, -1, id, 0);
}
static int ksp_expr(KspParser *p, int prec) {
    if (++p->depth > 64) return ksp_error(p, 154, "scoped expression exceeds depth limit");
    int n = ksp_atom(p);
    while (n >= 0) {
        int priority = ksp_is(p, "*") ? 2 : ksp_is(p, "+") || ksp_is(p, "-") ? 1 : 0;
        if (priority <= prec) break;
        ScopedOp op = ksp_is(p, "*") ? KSP_MUL : ksp_is(p, "+") ? KSP_ADD : KSP_SUB;
        ksp_scan(p, p->end);
        int right = ksp_expr(p, priority);
        n = right < 0 ? -1 : ksp_node(p, op, n, right, -1, 0);
    }
    --p->depth;
    return n;
}

static int ksp_body(KspParser *p) {
    int block = ksp_eat(p, "{");
    if (!block && !ksp_need(p, "=>")) return -1;
    for (;;) {
        int final = !block || ksp_eat(p, "return");
        if (ksp_eat(p, "panic")) {
            if (!ksp_need(p, "(")) return -1;
            size_t size = (size_t)(p->end - p->at);
            if (size < 2 || size > 129 || *p->at != '"' || p->end[-1] != '"' ||
                memchr(p->at, '\\', size) || memchr(p->at, '\n', size))
                return ksp_error(p, 154, "expected a short literal panic message");
            int n = ksp_stmt(p, KSP_PANIC, -1, -1);
            if (n < 0) return -1;
            memcpy(p->program->stmts[n].message, p->at + 1, size - 2);
            ksp_scan(p, p->end);
            if (!ksp_need(p, ")")) return -1;
            break;
        }
        if (!final && ksp_eat(p, "print")) {
            if (!ksp_need(p, "(")) return -1;
            int n = ksp_expr(p, 0);
            if (n < 0 || !ksp_need(p, ")") || ksp_stmt(p, KSP_PRINT, -1, n) < 0) return -1;
            continue;
        }
        if (!final && ksp_is(p, "}")) {
            p->unit[p->task] = 1;
            int zero = ksp_node(p, KSP_INT, -1, -1, -1, 0);
            if (zero < 0 || ksp_stmt(p, KSP_RETURN, -1, zero) < 0) return -1;
            break;
        }
        if (!final && ksp_letter(*p->at)) {
            const char *start = p->at;
            char name[64];
            if (ksp_name(p, name) < 0) return -1;
            if (ksp_eat(p, "=")) {
                int slot = ksp_slot(p, name);
                if (slot >= 0 && p->fields[slot][0])
                    return ksp_error(p, 188, "edit requires a mutable binding");
                if (ksp_access(p, slot, 2) < 0) return -1;
                int n = ksp_expr(p, 0);
                if (n < 0 || ksp_stmt(p, KSP_SET, slot, n) < 0) return -1;
                continue;
            }
            ksp_scan(p, start);
        }
        p->statement = final ? NULL : p->at;
        int n = ksp_expr(p, 0);
        p->statement = NULL;
        if (n < 0 || ksp_stmt(p, final ? KSP_RETURN : KSP_EVAL, -1, n) < 0) return -1;
        if (final) break;
    }
    return !block || ksp_need(p, "}") ? 0 : -1;
}

static int ksp_spawn(KspParser *p, const char *name) {
    if (!ksp_need(p, "(") || !ksp_need(p, "fn") || !ksp_need(p, "(") ||
        !ksp_need(p, ")")) return -1;
    if (p->program->task_count == KSP_TASKS) return ksp_error(p, 188, "scoped task limit is 64");
    int id = p->program->task_count++;
    strcpy(p->program->tasks[id].name, name);
    p->live[id] = 1;
    p->task = id;
    int parent = p->tail;
    p->tail = -1;
    if (ksp_body(p) < 0 || !ksp_need(p, ")")) return -1;
    p->tail = parent;
    p->task = -1;
    return ksp_stmt(p, KSP_SPAWN, id, -1);
}

static int ksp_parent(KspParser *p);
static int ksp_scope(KspParser *p) {
    if (p->scope[0]) return ksp_error(p, 154, "nested scopes are outside the executable profile");
    if (!ksp_need(p, "|") || ksp_name(p, p->scope) < 0 ||
        !ksp_need(p, "|") || !ksp_need(p, "{")) return -1;
    if (ksp_slot(p, p->scope) >= 0) return ksp_error(p, 188, "scope shadows a binding");
    p->scope_base = p->program->slot_count;
    p->task_base = p->program->task_count;
    if (ksp_stmt(p, KSP_ENTER, -1, -1) < 0) return -1;
    int entry = p->tail;
    while (!ksp_eat(p, "}")) {
        if (ksp_parent(p) < 0) return -1;
    }
    p->program->stmts[entry].id = p->program->task_count - p->task_base;
    for (int i = p->task_base; i < p->program->task_count; ++i) p->live[i] = 0;
    for (int i = p->scope_base; i < p->program->slot_count; ++i) p->slots[i][0] = 0;
    p->scope[0] = 0;
    return ksp_stmt(p, KSP_EXIT, -1, -1);
}
static int ksp_parent(KspParser *p) {
    if (ksp_is(p, "par")) {
        p->scope_at = p->at;
        p->parent_actions = 0;
        ksp_scan(p, p->end);
        return ksp_scope(p);
    }
    if (ksp_eat(p, "let")) {
        char name[64];
        int mut = ksp_eat(p, "mut");
        if (ksp_name(p, name) < 0 || ksp_fresh(p, name) < 0) return -1;
        int annotation = ksp_eat(p, ":");
        KspRecord *record = annotation ? ksp_record(p) : NULL;
        if (record) {
            if (mut) return ksp_error(p, 154, "scoped record bindings are immutable");
            return ksp_bind_record(p, name, record);
        }
        if ((annotation && !ksp_need(p, "Int")) || !ksp_need(p, "=")) return -1;
        if (p->scope[0] && ksp_eat(p, p->scope)) {
            if (mut || annotation || !ksp_eat(p, ".") || !ksp_eat(p, "spawn"))
                return ksp_error(p, 187, "a scope token may only create a local task handle");
            return ksp_spawn(p, name);
        }
        int n = ksp_expr(p, 0);
        if (n < 0) return -1;
        if (p->program->slot_count == KSP_SLOTS) return ksp_error(p, 154, "scoped binding limit is 256");
        int slot = p->program->slot_count++;
        strcpy(p->slots[slot], name);
        p->mut[slot] = (unsigned char)mut;
        return ksp_stmt(p, KSP_SET, slot, n);
    }
    if (ksp_eat(p, "print")) {
        if (!ksp_need(p, "(")) return -1;
        int n = ksp_expr(p, 0);
        return n < 0 || !ksp_need(p, ")") ? -1 : ksp_stmt(p, KSP_PRINT, -1, n);
    }
    if (p->scope[0] && ksp_eat(p, p->scope)) {
        if (!ksp_eat(p, ".")) return ksp_error(p, 187, "scope token may not escape");
        if (ksp_eat(p, "spawn")) {
            char name[64];
            snprintf(name, sizeof(name), "#%d", p->program->task_count - p->task_base);
            return ksp_spawn(p, name);
        }
        if (!ksp_eat(p, "cancel")) return ksp_error(p, 188, "expected spawn or cancel on scope token");
        if (!ksp_need(p, "(") || !ksp_need(p, ")")) return -1;
        return ksp_stmt(p, KSP_CANCEL, -1, -1);
    }
    if (ksp_eat(p, "return")) return ksp_error(p, 187, "return cannot escape a parallel scope");
    if (ksp_letter(*p->at)) {
        char name[64];
        const char *start = p->at;
        if (ksp_name(p, name) < 0) return -1;
        if (ksp_eat(p, "=")) {
            int slot = ksp_slot(p, name);
            int n = ksp_expr(p, 0);
            if (n >= 0 && slot >= 0 && p->fields[slot][0])
                return ksp_error(p, 188, "edit requires a mutable binding");
            if (n < 0 || ksp_access(p, slot, 2) < 0) return -1;
            return ksp_stmt(p, KSP_SET, slot, n);
        }
        ksp_scan(p, start);
    }
    p->statement = p->at;
    int n = ksp_expr(p, 0);
    p->statement = NULL;
    return n < 0 ? -1 : ksp_stmt(p, KSP_EVAL, -1, n);
}

static int scoped_parse(const char *source, ScopedProgram *out) {
    if (!strstr(source, "par")) return 0;
    KspParser p = {0};
    p.program = out;
    p.source = source;
    p.task = p.tail = -1;
    ksp_scan(&p, source);
    while (*p.at) {
        if (ksp_is(&p, "par")) {
            ksp_scan(&p, p.end);
            if (ksp_is(&p, "|")) break;
        } else ksp_scan(&p, p.end);
    }
    if (!*p.at) return 0;
    memset(out, 0, sizeof(*out));
    out->first = -1;
    ksp_scan(&p, source);
    for (;;) {
        char name[64];
        if (ksp_eat(&p, "type")) {
            if (ksp_declare_record(&p) < 0) return -1;
            continue;
        }
        if (!ksp_need(&p, "fn")) return -1;
        if (ksp_record(&p)) return ksp_error(&p, 154, "scoped constructor conflicts with a function");
        if (ksp_is(&p, "print") || ksp_is(&p, "panic") || ksp_is(&p, "cancelled"))
            return ksp_error(&p, 154, "scoped function shadows a built-in operation");
        if (ksp_name(&p, name) < 0) return -1;
        if (!strcmp(name, "main")) break;
        if (ksp_function(&p, name) < 0) return -1;
    }
    if (!ksp_need(&p, "(") || !ksp_need(&p, ")")) return -1;
    if (ksp_eat(&p, "{")) {
        out->implicit_main_result = 1;
        return ksp_error(&p, 154, "executable par requires fn main() -> Int");
    }
    if (!ksp_need(&p, "->") || !ksp_need(&p, "Int") || !ksp_need(&p, "{")) return -1;
    while (!ksp_eat(&p, "return")) {
        if (ksp_parent(&p) < 0) return -1;
    }
    int n = ksp_expr(&p, 0);
    if (n < 0 || ksp_stmt(&p, KSP_RETURN, -1, n) < 0 || !ksp_need(&p, "}")) return -1;
    if (*p.at) return ksp_error(&p, 154, "expected end of scoped program");
    return 1;
}
#endif
