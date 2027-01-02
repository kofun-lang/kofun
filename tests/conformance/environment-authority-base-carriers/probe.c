/* Inject only the test payload and observations into the compiled entry.
 * Exercise both normal cleanup and the failed-invocation backstop. */
#include <assert.h>
#include <stdlib.h>
#include <stddef.h>

enum { NORMAL, FAILURE, REVERSED, MISSING_CHILD, MISSING_ROOT };
static int fault;
static size_t env_live, env_allocations, env_releases, env_attempts, env_fail_at;
static size_t entries, attempts, clean_releases, refused, retirements;

static void *count_alloc(size_t n) {
    if (++env_attempts == env_fail_at) return NULL;
    void *p = malloc(n);
    if (p) { ++env_allocations; ++env_live; }
    return p;
}

static void count_free(void *p) {
    if (p) { assert(env_live); --env_live; ++env_releases; free(p); }
}

#define main run_product
#include "product.c"
#undef main
#include "leaves.c"
#include "handle.c"

static void probe_entry(KofunRootAuthority *root, KofunRootIdentity invocation) {
    ++entries;
    if (fault == NORMAL) check_leaf_calls(root, invocation);
    if (fault == NORMAL || fault == FAILURE) {
        check_authority_calls(root, invocation, fault == FAILURE);
        return;
    }
    KofunEnvironmentAuthority slot = {0};
    void *payload = sentinel_new();
    assert(kofun_env_authority_new(&slot, root, invocation, &payload, handle_call_free));
    int64_t result = 0;
    assert(helper_consume(root, invocation, &result, &slot) && result == 2);
    assert(!slot.generation && sentinel_live == (size_t)(fault == MISSING_CHILD));
    assert(kofun_root_edit_borrow(root, invocation));
}

static void execute(int mode) {
    fault = mode;
    attempts = clean_releases = refused = retirements = entries = 0;
    assert(run_product() == (mode == NORMAL ? 0 : 1));
    assert(entries == 1 && retirements == 1 && kofun_root.phase == ROOT_IDLE);
    assert(!env_live && !sentinel_live && !kofun_env_authority_outstanding());
    assert(env_allocations == env_releases && sentinel_allocations == sentinel_releases);
    assert(attempts == (size_t)(mode != MISSING_ROOT));
    assert(refused == (size_t)(mode == REVERSED || mode == MISSING_CHILD));
    assert(clean_releases == (size_t)(mode == NORMAL || mode == FAILURE));
    assert(kofun_failed == (mode == FAILURE || mode == MISSING_CHILD));
}

int main(void) {
    assert(!check_leaves() && !check_handle());
    execute(NORMAL);
    execute(FAILURE);
    execute(REVERSED);
    execute(MISSING_ROOT);
    execute(MISSING_CHILD);
    for (int i = 0; i < 128; ++i) execute(NORMAL);
    return 0;
}
