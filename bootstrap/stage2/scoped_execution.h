/* Runtime support used only by emitted scoped Core translation units.
 * One caller owns the scope. Task environments and the captured places stay
 * on the parent's stack through the last implicit join. A worker never reads
 * another task's result. Integer values require no implicit destruction. */
#ifndef KOFUN_SCOPED_EXECUTION_H
#define KOFUN_SCOPED_EXECUTION_H
#include "scoped_parallel_v1.c"
#include <inttypes.h>
#include <stdio.h>

typedef struct {
    int64_t *slots;
    int64_t result;
} KofunTaskEnv;
typedef struct {
    KofunParScope scope;
    KofunParHandle handles[KOFUN_PAR_MAX_TASKS];
    KofunTaskEnv env[KOFUN_PAR_MAX_TASKS];
    int64_t slots[256];
} KofunScopedFrame;

static inline int scoped_status(KofunParStatus status) {
    if (status == KOFUN_PAR_OK) return 0;
    fprintf(stderr, "%s\n", kofun_par_status_message(status));
    return 1;
}

static inline int scoped_finish(KofunScopedFrame *frame, const char *parent_panic) {
    KofunParScope *scope = &frame->scope;
    if (scope->open) {
        KofunParReport report;
        if (parent_panic) kofun_par_scope_cancel(scope);
        if (scoped_status(kofun_par_scope_exit(scope, &report))) return 1;
        if (report.outcome == KOFUN_PAR_PANIC) {
            fprintf(stderr, "panic: %s\n", report.primary_message);
            for (uint32_t i = 0; i < report.related_count; ++i) {
                fprintf(stderr, "related panic: %s\n", scope->tasks[report.related[i]].panic_message);
            }
            return 1;
        }
        if (report.outcome == KOFUN_PAR_CANCELLED && !parent_panic) {
            fputs("cancelled\n", stderr);
            return 1;
        }
    }
    if (!parent_panic) return 0;
    fprintf(stderr, "panic: %s\n", parent_panic);
    return 1;
}

static inline int scoped_spawn(KofunScopedFrame *frame, uint32_t id, KofunParBody body) {
    frame->env[id].slots = frame->slots;
    KofunParStatus status = kofun_par_spawn(&frame->scope, body, &frame->env[id],
                                           NULL, &frame->handles[id]);
    if (!scoped_status(status)) return 0;
    scoped_finish(frame, NULL);
    return 1;
}

static inline int scoped_join(KofunScopedFrame *frame, uint32_t id, int64_t *result) {
    KofunParOutcome outcome;
    if (scoped_status(kofun_par_join(&frame->scope, frame->handles[id], &outcome)) ||
        outcome != KOFUN_PAR_SUCCESS) {
        scoped_finish(frame, NULL);
        return 1;
    }
    *result = frame->env[id].result;
    return 0;
}

/* Check before the C operation. Even an intermediate overflow is a panic. */
static inline bool scoped_add(int64_t *left, int64_t right) {
    if ((right > 0 && *left > INT64_MAX - right) ||
        (right < 0 && *left < INT64_MIN - right)) return false;
    *left += right;
    return true;
}
static inline bool scoped_sub(int64_t *left, int64_t right) {
    if ((right < 0 && *left > INT64_MAX + right) ||
        (right > 0 && *left < INT64_MIN + right)) return false;
    *left -= right;
    return true;
}
static inline bool scoped_mul(int64_t *left, int64_t right) {
    if (right > 0 && (*left > INT64_MAX / right || *left < INT64_MIN / right)) return false;
    if (right < 0 && ((*left < 0 && *left < INT64_MAX / right) ||
                      (*left > 0 && right < INT64_MIN / *left))) return false;
    *left *= right;
    return true;
}
#endif
