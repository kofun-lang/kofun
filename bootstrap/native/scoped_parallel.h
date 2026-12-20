/*
 * Direct Linux lowering of the checked RFC-0003 plan.
 *
 * Each lexical spawn has its own result, failure and completion word. At most
 * four workers run at once. Before reusing a stack we wait for its last
 * occupant to exit. This scheduling wait does not consume a handle or end its
 * ownership interval. CLONE_CHILD_CLEARTID makes the kernel clear the word
 * and wake a futex waiter after the worker has stopped using the stack.
 * Failing to obtain a thread runs that body once on the calling thread.
 *
 * r15/x19 points at zero-filled RW storage. r14/x20 distinguishes a worker
 * from the synchronous fallback, and r13/x21 saves its initial stack pointer
 * for failure paths out of nested expressions. rax/x0 holds expression results.
 * No libc, linker, target toolchain, or executable writable segment is needed.
 */
#include "../stage2/scoped_program.h"

enum {
    PAR_WORKERS = 4,
    PAR_PAGE = 65536,
    PAR_BASE = 0x800000,
    PAR_CANCEL = 0,
    PAR_REPORTED,
    PAR_PARENT_PANIC,
    PAR_TID,
    PAR_FAILURE = PAR_TID + KSP_TASKS,
    PAR_VALUE = PAR_FAILURE + KSP_TASKS,
    PAR_LOCAL = PAR_VALUE + KSP_TASKS,
    PAR_SNAPSHOT = PAR_LOCAL + KSP_SLOTS,
    PAR_WORDS = PAR_SNAPSHOT + PAR_WORKERS * KSP_SLOTS,
};
_Static_assert(PAR_WORDS <= 4096, "scoped words must fit AArch64 ldr/str");
_Static_assert(KSP_NODES * 16 + 1024 <= PAR_PAGE, "worker stack bound");

typedef struct {
    Bytes text;
    bool arm;
    const ScopedProgram *plan;
    size_t print_int;
    int task; /* -1 is the parent */
    Offsets overflow, unwind;
} ParEmitter;

static void par_immediate(ParEmitter *p, int64_t value) {
    if (p->arm) a64_load_immediate(&p->text, 0, value);
    else x64_mov_register_imm64(&p->text, X64_RAX, value);
}

static void par_arg(ParEmitter *p, unsigned index, int64_t value) {
    static const unsigned args[] = {X64_RDI, X64_RSI, X64_RDX, X64_R10, X64_R8};
    if (p->arm) a64_load_immediate(&p->text, index, value);
    else x64_mov_register_imm64(&p->text, args[index], value);
}

static void par_syscall(ParEmitter *p, unsigned x86, unsigned arm) {
    if (p->arm) {
        a64_movz(&p->text, 8, arm);
        a64_svc(&p->text);
    } else {
        par_immediate(p, x86);
        x64_syscall(&p->text);
    }
}

static void par_load(ParEmitter *p, unsigned word) {
    if (p->arm) a64_load_u64(&p->text, 0, 19, word * 8);
    else {
        /* mov rax, [r15 + disp32] */
        byte(&p->text, 0x49);
        byte(&p->text, 0x8b);
        byte(&p->text, 0x87);
        u32_le(&p->text, word * 8);
    }
}

static void par_store(ParEmitter *p, unsigned word) {
    if (p->arm) a64_store_u64(&p->text, 0, 19, word * 8);
    else {
        /* mov [r15 + disp32], rax */
        byte(&p->text, 0x49);
        byte(&p->text, 0x89);
        byte(&p->text, 0x87);
        u32_le(&p->text, word * 8);
    }
}

static void par_set(ParEmitter *p, unsigned word, int64_t value) {
    par_immediate(p, value);
    par_store(p, word);
}

static void par_fence(ParEmitter *p) {
    if (p->arm) a64_word(&p->text, 0xd5033bbf); /* dmb ish */
}

static size_t par_jump(ParEmitter *p) {
    return p->arm ? a64_core_branch(&p->text) : x64_local_jmp(&p->text);
}

static void par_patch_jump(ParEmitter *p, size_t field, size_t target) {
    if (p->arm) a64_patch_imm26(&p->text, field, target);
    else x64_patch_rel32(&p->text, field, target);
}

static size_t par_if(ParEmitter *p, unsigned x86, unsigned arm) {
    if (p->arm) return a64_core_conditional(&p->text, 0x54000000 | arm);
    return x64_local_jcc(&p->text, (uint8_t)x86);
}

static size_t par_test(ParEmitter *p, bool zero) {
    if (p->arm)
        return a64_core_conditional(&p->text, zero ? 0xb4000000 : 0xb5000000);
    const uint8_t test[] = {0x48, 0x85, 0xc0}; /* test rax, rax */
    x64_emit(&p->text, test, sizeof(test));
    return x64_local_jcc(&p->text, zero ? 0x84 : 0x85);
}

static void par_bind(ParEmitter *p, size_t field) {
    if (p->arm) a64_patch_imm19(&p->text, field, p->text.length);
    else x64_patch_rel32(&p->text, field, p->text.length);
}

static void par_bind_all(ParEmitter *p, Offsets *jumps) {
    for (size_t i = 0; i < jumps->length; ++i) par_bind(p, jumps->fields[i]);
    free(jumps->fields);
    *jumps = (Offsets){0};
}

static void par_exit(ParEmitter *p, int status) {
    par_arg(p, 0, status);
    par_syscall(p, 60, 93); /* exit the current thread */
}

static void par_write(ParEmitter *p, const char *message) {
    size_t skip = par_jump(p);
    size_t start = p->text.length;
    bytes_text(&p->text, message);
    if (p->arm) bytes_align(&p->text, 4);
    par_patch_jump(p, skip, p->text.length);
    par_arg(p, 0, 2);
    par_arg(p, 1, IMAGE_BASE + TEXT_OFFSET + start);
    par_arg(p, 2, (int64_t)strlen(message));
    par_syscall(p, 1, 64); /* write(stderr, literal, length) */
}

static void par_print(ParEmitter *p) {
    if (p->arm) {
        size_t call = p->text.length;
        a64_word(&p->text, 0x94000000); /* bl print_int */
        a64_patch_imm26(&p->text, call, p->print_int);
    } else {
        x64_mov_register_operand(&p->text, X64_RDI, target_register_operand(X64_RAX));
        byte(&p->text, 0xe8);
        size_t call = p->text.length;
        u32_le(&p->text, 0);
        x64_patch_rel32(&p->text, call, p->print_int);
    }
}

/*
 * The word starts at 1, not a PID. FUTEX_WAIT on 1 and a reload handle
 * completion between the load and sleep, interruption and spurious wakeups.
 * A slot for a spawn skipped by unwinding is still zero and cannot block.
 */
static void par_wait(ParEmitter *p, int id) {
    size_t again = p->text.length;
    par_load(p, PAR_TID + id);
    size_t done = par_test(p, true);
    par_arg(p, 0, PAR_BASE + (PAR_TID + id) * 8);
    par_arg(p, 1, 0); /* FUTEX_WAIT, shared as required by clear_child_tid */
    par_arg(p, 2, 1);
    par_arg(p, 3, 0);
    par_syscall(p, 202, 98);
    size_t back = par_jump(p);
    par_patch_jump(p, back, again);
    par_bind(p, done);
    par_fence(p);
}

static unsigned par_slot(const ParEmitter *p, int slot) {
    if (p->task >= 0) {
        unsigned mode = p->plan->tasks[p->task].access[slot];
        if (mode == 1 || mode == 3)
            return PAR_SNAPSHOT + (p->task % PAR_WORKERS) * KSP_SLOTS + slot;
    }
    return PAR_LOCAL + slot;
}

static void par_binary(ParEmitter *p, ScopedOp op) {
    Bytes *text = &p->text;
    if (p->arm) {
        a64_pop(text, 1);
        if (op == KSP_EQ || op == KSP_LT) {
            a64_word(text, 0xeb00003f); /* cmp x1, x0 */
            a64_word(text, op == KSP_EQ ? 0x9a9f17e0 : 0x9a9fa7e0); /* cset */
            return;
        }
        if (op == KSP_MUL) {
            a64_word(text, 0x9b407c22); /* smulh x2, x1, x0 */
            a64_word(text, 0x9b007c20); /* mul x0, x1, x0 */
            a64_word(text, 0xeb80fc5f); /* cmp x2, x0, asr #63 */
        } else {
            /* adds/subs x0, x1, x0 */
            a64_word(text, op == KSP_ADD ? 0xab000020 : 0xeb000020);
        }
    } else {
        byte(text, 0x59); /* pop rcx */
        if (op == KSP_EQ || op == KSP_LT) {
            const uint8_t compare[] = {
                0x48, 0x39, 0xc1, /* cmp rcx, rax */
                0x0f, op == KSP_EQ ? 0x94 : 0x9c, 0xc0, /* sete/setl al */
                0x0f, 0xb6, 0xc0 /* movzx eax, al */
            };
            x64_emit(text, compare, sizeof(compare));
            return;
        }
        if (op == KSP_MUL) {
            const uint8_t mul[] = {0x48, 0x0f, 0xaf, 0xc1}; /* imul rax, rcx */
            x64_emit(text, mul, sizeof(mul));
        } else if (op == KSP_SUB) {
            const uint8_t sub[] = {
                0x48, 0x29, 0xc1, /* sub rcx, rax */
                0x48, 0x89, 0xc8  /* mov rax, rcx */
            };
            x64_emit(text, sub, sizeof(sub));
        } else {
            const uint8_t add[] = {0x48, 0x01, 0xc8}; /* add rax, rcx */
            x64_emit(text, add, sizeof(add));
        }
    }
    offsets_add(&p->overflow, par_if(p, 0x80, op == KSP_MUL ? 1 : 6));
}

static void par_expression(ParEmitter *p, int index) {
    const ScopedExpr *expr = &p->plan->exprs[index];
    switch (expr->op) {
    case KSP_INT:
        par_immediate(p, expr->value);
        break;
    case KSP_LOCAL:
        par_load(p, par_slot(p, expr->id));
        break;
    case KSP_CANCELLED:
        par_load(p, PAR_CANCEL);
        par_fence(p);
        break;
    case KSP_JOIN:
        par_wait(p, expr->id);
        par_load(p, PAR_FAILURE + expr->id);
        offsets_add(&p->unwind, par_test(p, false));
        par_load(p, PAR_VALUE + expr->id);
        break;
    case KSP_ADD: case KSP_SUB: case KSP_MUL: case KSP_EQ: case KSP_LT:
        par_expression(p, expr->left);
        if (p->arm) a64_push(&p->text, 0);
        else byte(&p->text, 0x50); /* push rax */
        par_expression(p, expr->right);
        par_binary(p, expr->op);
        break;
    }
}

static void par_simple(ParEmitter *p, const ScopedStmt *stmt) {
    par_expression(p, stmt->expr);
    if (stmt->kind == KSP_SET) par_store(p, par_slot(p, stmt->id));
    if (stmt->kind == KSP_PRINT) par_print(p);
}

static void par_cancel(ParEmitter *p) {
    par_fence(p);
    par_set(p, PAR_CANCEL, 1);
}

static void par_spawn(ParEmitter *p, int id) {
    Bytes *text = &p->text;
    if (id >= PAR_WORKERS) par_wait(p, id - PAR_WORKERS);
    p->task = id;
    for (int slot = 0; slot < p->plan->slot_count; ++slot) {
        unsigned target = par_slot(p, slot);
        if (target == (unsigned)(PAR_LOCAL + slot)) continue;
        par_load(p, PAR_LOCAL + slot);
        par_store(p, target);
    }
    par_set(p, PAR_TID + id, 1);
    par_fence(p);
    /*
     * CLONE_VM | CLONE_FS | CLONE_FILES | CLONE_SIGHAND | CLONE_THREAD |
     * CLONE_SYSVSEM | CLONE_CHILD_CLEARTID. The last two arguments are
     * child_tid/tls on x86-64 but tls/child_tid on AArch64.
     */
    par_arg(p, 0, 0x250f00);
    par_arg(p, 1, PAR_BASE + (2 + id % PAR_WORKERS) * PAR_PAGE);
    par_arg(p, 2, 0);
    par_arg(p, p->arm ? 3 : 4, 0);
    par_arg(p, p->arm ? 4 : 3, PAR_BASE + (PAR_TID + id) * 8);
    par_syscall(p, 56, 220); /* clone */
    if (p->arm) a64_compare_zero(text, 0);
    else {
        const uint8_t test[] = {0x48, 0x85, 0xc0};
        x64_emit(text, test, sizeof(test));
    }
    size_t parent = par_if(p, 0x8f, 12); /* signed > 0 */
    if (p->arm) {
        a64_move_register(text, 20, 0);
        a64_word(text, 0x910003f5); /* mov x21, sp */
    } else {
        x64_mov_register_operand(text, X64_R14, target_register_operand(X64_RAX));
        x64_mov_register_operand(text, X64_R13, target_register_operand(X64_RSP));
    }
    Offsets parent_overflow = p->overflow;
    p->overflow = (Offsets){0};
    for (int i = p->plan->tasks[id].first; i >= 0; i = p->plan->stmts[i].next) {
        const ScopedStmt *stmt = &p->plan->stmts[i];
        if (stmt->kind == KSP_PANIC) {
            par_set(p, PAR_FAILURE + id, 1);
            par_cancel(p);
        } else if (stmt->kind == KSP_RETURN) {
            par_expression(p, stmt->expr);
            par_store(p, PAR_VALUE + id);
        } else {
            par_simple(p, stmt);
        }
    }
    if (p->overflow.length) {
        size_t success = par_jump(p);
        par_bind_all(p, &p->overflow);
        par_set(p, PAR_FAILURE + id, 2);
        par_cancel(p);
        par_patch_jump(p, success, text->length);
    }
    p->overflow = parent_overflow;
    p->task = -1;
    par_fence(p);
    if (p->arm) a64_move_register(text, 0, 20);
    else x64_mov_register_operand(text, X64_RAX, target_register_operand(X64_R14));
    size_t fallback = par_test(p, false);
    par_exit(p, 0);
    par_bind(p, fallback);
    if (p->arm) a64_word(text, 0x910002bf); /* mov sp, x21 */
    else x64_mov_register_operand(text, X64_RSP, target_register_operand(X64_R13));
    par_set(p, PAR_TID + id, 0);
    par_bind(p, parent);
}

static void par_report(ParEmitter *p, int id) {
    const char *message = NULL;
    for (int i = p->plan->tasks[id].first; i >= 0; i = p->plan->stmts[i].next) {
        const ScopedStmt *stmt = &p->plan->stmts[i];
        if (stmt->kind == KSP_PANIC) message = stmt->message;
    }
    par_load(p, PAR_FAILURE + id);
    size_t success = par_test(p, true);
    par_load(p, PAR_REPORTED);
    size_t primary = par_test(p, true);
    par_write(p, "related ");
    par_bind(p, primary);
    par_set(p, PAR_REPORTED, 1);
    if (message != NULL) {
        par_load(p, PAR_FAILURE + id);
        if (p->arm) a64_word(&p->text, 0xf100041f); /* cmp x0, #1 */
        else {
            const uint8_t cmp[] = {0x48, 0x83, 0xf8, 0x01}; /* cmp rax, 1 */
            x64_emit(&p->text, cmp, sizeof(cmp));
        }
        size_t overflow = par_if(p, 0x85, 1); /* jne */
        char line[sizeof(p->plan->stmts[0].message) + 16];
        snprintf(line, sizeof(line), "panic: %s\n", message);
        par_write(p, line);
        size_t done = par_jump(p);
        par_bind(p, overflow);
        par_write(p, "panic: integer overflow\n");
        par_patch_jump(p, done, p->text.length);
    } else {
        par_write(p, "panic: integer overflow\n");
    }
    par_bind(p, success);
}

static void par_drain(ParEmitter *p, int first, int end) {
    /* A failed explicit join or a fault in the parent skips the rest of
     * the scope. All paths use the same barrier, including normal fallthrough. */
    if (p->overflow.length) {
        size_t normal = par_jump(p);
        par_bind_all(p, &p->overflow);
        par_set(p, PAR_PARENT_PANIC, 1);
        par_cancel(p);
        par_patch_jump(p, normal, p->text.length);
    }
    par_bind_all(p, &p->unwind);
    for (int id = first; id < end; ++id) par_wait(p, id);
    for (int id = first; id < end; ++id) par_report(p, id);
    par_load(p, PAR_REPORTED);
    size_t no_panic = par_test(p, true);
    par_exit(p, 1);
    par_bind(p, no_panic);
    par_load(p, PAR_PARENT_PANIC);
    size_t normal = par_test(p, true);
    par_write(p, "panic: integer overflow\n");
    par_exit(p, 1);
    par_bind(p, normal);
    par_load(p, PAR_CANCEL);
    size_t success = par_test(p, true);
    par_write(p, "cancelled\n");
    par_exit(p, 1);
    par_bind(p, success);
}

static void par_emit(ParEmitter *p) {
    Bytes *text = &p->text;
    size_t entry = par_jump(p);
    p->print_int = p->arm ? a64_function_print_runtime(text)
                          : x64_function_print_runtime(text);
    par_patch_jump(p, entry, text->length);
    if (p->arm) a64_load_immediate(text, 19, PAR_BASE);
    else x64_mov_register_imm64(text, X64_R15, PAR_BASE);

    int first = 0, end = 0;
    Offsets outer_overflow = {0};
    for (int i = p->plan->first; i >= 0; i = p->plan->stmts[i].next) {
        const ScopedStmt *stmt = &p->plan->stmts[i];
        switch (stmt->kind) {
        case KSP_ENTER:
            first = end;
            outer_overflow = p->overflow;
            p->overflow = (Offsets){0};
            break;
        case KSP_EXIT:
            par_drain(p, first, end);
            p->overflow = outer_overflow;
            break;
        case KSP_SPAWN:
            par_spawn(p, stmt->id);
            end = stmt->id + 1;
            break;
        case KSP_CANCEL:
            par_cancel(p);
            break;
        case KSP_SET: case KSP_PRINT: case KSP_EVAL:
            par_simple(p, stmt);
            break;
        case KSP_RETURN:
            par_expression(p, stmt->expr);
            if (!p->arm)
                x64_mov_register_operand(text, X64_RDI, target_register_operand(X64_RAX));
            par_syscall(p, 60, 93);
            break;
        case KSP_PANIC:
            fatal("invalid scoped parent plan");
        }
    }
    par_exit(p, 0);
    if (p->overflow.length) {
        par_bind_all(p, &p->overflow);
        par_write(p, "panic: integer overflow\n");
        par_exit(p, 1);
    }
}

/* Use a separate 64 KiB-aligned RW segment for state and four bounded
 * worker stacks. Neither this segment nor the scheduler enters a non-par ELF. */
static bool par_image(const ScopedProgram *plan, uint16_t machine, const char *path) {
    ParEmitter emitter = {.arm = machine == 183, .plan = plan, .task = -1};
    bytes_init(&emitter.text);
    par_emit(&emitter);
    uint64_t size = TEXT_OFFSET + emitter.text.length;
    uint64_t rw_offset = (size + PAR_PAGE - 1) / PAR_PAGE * PAR_PAGE;
    if (IMAGE_BASE + rw_offset > PAR_BASE) fatal("scoped Core exceeds RX bound");
    Bytes image;
    bytes_init(&image);
    elf_header(&image, machine);
    load_segment(&image, 5, 0, IMAGE_BASE, size, size, PAR_PAGE);
    load_segment(&image, 6, rw_offset, PAR_BASE, 1, (1 + PAR_WORKERS) * PAR_PAGE, PAR_PAGE);
    bytes_append(&image, &emitter.text);
    bytes_pad_to(&image, rw_offset + 1);
    bool ok = write_image(path, &image);
    free(image.data);
    free(emitter.text.data);
    return ok;
}
