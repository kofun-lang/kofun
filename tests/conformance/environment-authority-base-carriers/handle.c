/* Only the probe supplies a payload. Reusing the first free cell makes
 * address reuse deterministic even under an allocator with quarantine. */
#include <assert.h>
#include <string.h>

static unsigned char sentinel_pool[32];
static size_t sentinel_allocations, sentinel_releases, sentinel_live;

static void *sentinel_new(void) {
    for (size_t i = 0; i < sizeof(sentinel_pool); ++i) {
        if (sentinel_pool[i]) continue;
        sentinel_pool[i] = 1;
        ++sentinel_allocations;
        ++sentinel_live;
        return &sentinel_pool[i];
    }
    assert(0 && "sentinel pool exhausted");
    return NULL;
}

static void sentinel_free(void *payload) {
    for (size_t i = 0; i < sizeof(sentinel_pool); ++i) {
        if (payload != &sentinel_pool[i]) continue;
        assert(sentinel_pool[i] == 1 && sentinel_live);
        sentinel_pool[i] = 0;
        ++sentinel_releases;
        --sentinel_live;
        return;
    }
    assert(0 && "unknown sentinel");
}

static void handle_refused(KofunEnvironmentAuthority *slot, KofunRootAuthority *root, KofunRootIdentity id) {
    KofunEnvironmentAuthority destination = {0};
    size_t releases = sentinel_releases;
    uint64_t generation = slot ? slot->generation : 0;
    assert(!kofun_env_authority_live(slot, root, id));
    assert(!kofun_env_authority_move(&destination, slot, root, id));
    assert(!kofun_env_authority_release(slot, root, id));
    assert(kofun_env_authority_empty(&destination));
    assert(!slot || slot->generation == generation);
    assert(sentinel_releases == releases);
}

static void handle_refused_new(KofunEnvironmentAuthority *slot, KofunRootAuthority *root, KofunRootIdentity id) {
    void *p = sentinel_new(), *original = p;
    size_t releases = sentinel_releases, records = env_live;
    uint64_t generation = slot ? slot->generation : 0;
    assert(!kofun_env_authority_new(slot, root, id, &p, sentinel_free));
    assert(p == original && sentinel_releases == releases && env_live == records);
    assert(!slot || slot->generation == generation);
    sentinel_free(p);
}

static void handle_reentrant_free(void *payload) {
    KofunRootAuthority *root = kofun_root.owner;
    KofunRootIdentity id = kofun_root.invocation;
    assert(kofun_root_edit_borrow(root, id));
    assert(kofun_env_authority_outstanding());
    assert(!kofun_root_release(root, id));
    assert(!kofun_env_authority_drain(root, id));
    sentinel_free(payload);
}

/* Simulate skipping cleanup in a function whose stack frame disappears. */
static void handle_abandon(KofunRootAuthority *root, KofunRootIdentity id) {
    KofunEnvironmentAuthority abandoned = {0};
    void *p = sentinel_new();
    assert(kofun_env_authority_new(&abandoned, root, id, &p, sentinel_free));
}

static void handle_repeated(KofunRootAuthority *root, KofunRootIdentity id) {
    KofunEnvironmentAuthority slots[16] = {{0}};
    uint64_t expected[16] = {0};
    uint32_t seed = 1541;
    size_t records = env_live, live = 0;
    for (unsigned i = 0; i < 8192; ++i) {
        seed = seed * UINT32_C(1664525) + UINT32_C(1013904223);
        size_t a = (seed >> 8) % 16, b = (seed >> 16) % 16;
        if (!expected[a]) {
            void *p = sentinel_new();
            assert(kofun_env_authority_new(&slots[a], root, id, &p, sentinel_free));
            assert(!p && slots[a].generation);
            expected[a] = slots[a].generation;
            ++live;
        } else if (seed & 1) {
            bool moved = kofun_env_authority_move(&slots[b], &slots[a], root, id);
            assert(moved == !expected[b]);
            if (moved) {
                expected[b] = expected[a];
                expected[a] = 0;
            }
        } else {
            assert(kofun_env_authority_release(&slots[a], root, id));
            expected[a] = 0;
            --live;
        }
        assert(sentinel_live == live && env_live == records + live);
        for (size_t j = 0; j < 16; ++j) {
            assert(slots[j].generation == expected[j]);
            assert(kofun_env_authority_live(&slots[j], root, id) == (expected[j] != 0));
            assert(kofun_env_authority_empty(&slots[j]) == (expected[j] == 0));
        }
    }
    for (size_t i = 0; i < 16; ++i)
        if (expected[i]) assert(kofun_env_authority_release(&slots[i], root, id));
    assert(!sentinel_live && env_live == records && !kofun_env_authority_outstanding());
}

static int check_handle(void) {
    KofunRootAuthority root = {0};
    KofunEnvironmentAuthority a = {0}, b = {0}, copy = {0};
    size_t records = env_live, allocations = env_allocations, releases = env_releases;
    assert(!sentinel_live && !kofun_env_authority_outstanding());
    assert(kofun_root_begin() && kofun_root_issue());
    KofunRootIdentity id = kofun_root.invocation, wrong = {id.generation + 1};
    handle_refused_new(&a, &kofun_root.issuer, id);
    assert(kofun_root_transfer(&root, id));
    KofunRootAuthority forged = root;
    handle_refused_new(&a, &forged, id);
    handle_refused_new(&a, &root, wrong);
    handle_refused_new(&a, NULL, id);
    handle_refused_new(NULL, &root, id);
    handle_refused(NULL, &root, id);
    handle_refused(&a, &root, id);
    env_fail_at = env_attempts + 1;
    handle_refused_new(&a, &root, id);
    assert(env_attempts == env_fail_at);
    env_fail_at = 0;

    void *p = sentinel_new(), *address = p, *absent = NULL;
    assert(!kofun_env_authority_new(&a, &root, id, NULL, sentinel_free));
    assert(!kofun_env_authority_new(&a, &root, id, &absent, sentinel_free));
    assert(!kofun_env_authority_new(&a, &root, id, &p, NULL) && p == address);
    assert(kofun_env_authority_new(&a, &root, id, &p, sentinel_free));
    assert(!p && a.generation && env_live == records + 1);
    assert(!kofun_root_release(&root, id));
    assert(kofun_env_authority_live(&a, &root, id));
    handle_refused_new(&a, &root, id);
    void *alias = address;
    assert(!kofun_env_authority_new(&b, &root, id, &alias, sentinel_free));
    assert(alias == address && sentinel_live == 1);
    uint64_t generation = kofun_env_authority_generation;
    kofun_env_authority_generation = generation - 1;
    handle_refused_new(&b, &root, id); /* duplicate identity */
    kofun_env_authority_generation = UINT64_MAX;
    handle_refused_new(&b, &root, id);
    kofun_env_authority_generation = generation;
    handle_refused(&a, &forged, id);
    handle_refused(&a, &root, wrong);
    /* Even a checked root borrow must match the record's invocation. */
    root.identity = kofun_root.invocation = wrong;
    assert(kofun_root_edit_borrow(&root, wrong));
    handle_refused(&a, &root, wrong);
    root.identity = kofun_root.invocation = id;

    unsigned char bytes[sizeof(a)];
    memcpy(bytes, &a, sizeof(a));
    memcpy(&copy, bytes, sizeof(copy));
    handle_refused(&copy, &root, id);
    copy.generation = (uint64_t)(uintptr_t)&a;
    handle_refused(&copy, &root, id);
    assert(!kofun_env_authority_move(&copy, &a, &root, id));
    assert(!kofun_env_authority_move(&a, &a, &root, id));
    assert(!kofun_env_authority_move(NULL, &a, &root, id));
    a.generation = 0;
    assert(!kofun_env_authority_empty(&a));
    handle_refused_new(&a, &root, id);
    handle_refused(&a, &root, id);
    a.generation = generation;
    assert(kofun_env_authority_move(&b, &a, &root, id));
    assert(kofun_env_authority_empty(&a) && b.generation == generation);
    handle_refused(&a, &root, id);
    assert(kofun_env_authority_release(&b, &root, id));
    handle_refused(&b, &root, id);
    assert(!sentinel_live && env_live == records);

    p = sentinel_new();
    assert(p == address);
    assert(kofun_env_authority_new(&a, &root, id, &p, handle_reentrant_free));
    assert(!p && a.generation > generation);
    copy = a;
    memcpy(&a, bytes, sizeof(a)); /* stale bytes in the actual current owner */
    handle_refused(&a, &root, id);
    a = copy;
    assert(kofun_env_authority_release(&a, &root, id));
    assert(kofun_env_authority_drain(&root, id));
    assert(kofun_root_release(&root, id));
    handle_refused_new(&a, &root, id);
    assert(kofun_root_finish());

    assert(kofun_root_begin() && kofun_root_issue());
    wrong = id;
    id = kofun_root.invocation;
    assert(kofun_root_transfer(&root, id));
    handle_refused_new(&a, &root, wrong);
    handle_refused(&copy, &root, id);
    handle_repeated(&root, id);
    p = sentinel_new();
    assert(kofun_env_authority_new(&a, &root, id, &p, sentinel_free));
    handle_abandon(&root, id);
    assert(!kofun_env_authority_drain(&root, wrong) && sentinel_live == 2);
    assert(!kofun_env_authority_drain(&root, id) && !sentinel_live);
    handle_refused(&a, &root, id);
    assert(kofun_root_release(&root, id) && kofun_root_finish());
    assert(!kofun_env_authority_outstanding() && env_live == records);
    assert(env_allocations - allocations == env_releases - releases);
    assert(sentinel_allocations == sentinel_releases);
    return 0;
}

static void handle_call_free(void *payload) {
    assert(kofun_root_edit_borrow(kofun_root.owner, kofun_root.invocation));
    sentinel_free(payload);
}

/* Run inside the real entry. Check every call before the wrapper's drain
 * can hide a missed parameter, local or return-slot cleanup. */
static void check_authority_calls(KofunRootAuthority *root, KofunRootIdentity invocation, bool failure) {
    enum { CONSUME, INSPECT, PASS, EARLY, NORMAL, FORWARD, PATH_FIRST, PATH_LAST, FAIL };
    assert(!kofun_failed && !sentinel_live && !kofun_env_authority_outstanding());
    assert(kofun_root_edit_borrow(root, invocation));
    for (int action = failure ? FAIL : CONSUME; action <= (failure ? FAIL : PATH_LAST); ++action) {
        size_t records = env_live, allocated = env_allocations, freed = env_releases;
        size_t issued = sentinel_allocations, released = sentinel_releases;
        KofunEnvironmentAuthority arg = {0};
        void *payload = sentinel_new();
        assert(kofun_env_authority_new(&arg, root, invocation, &payload, handle_call_free));
        assert(!payload && kofun_env_authority_live(&arg, root, invocation));
        uint64_t generation = arg.generation;
        int64_t result = INT64_MIN, n = 0;
        switch (action) {
        case CONSUME:
            assert(helper_consume(root, invocation, &result, &arg) && result == 2);
            break;
        case INSPECT: {
            KofunEnvironmentAuthority copy = arg;
            assert(!helper_inspect(root, invocation, &result, &copy) && result == INT64_MIN);
            assert(helper_inspect(root, invocation, &result, &arg) && result == 5);
            assert(arg.generation == generation && kofun_env_authority_live(&arg, root, invocation));
            assert(sentinel_releases == released && env_releases == freed);
            assert(kofun_env_authority_release(&arg, root, invocation));
            break;
        }
        case PASS: {
            KofunEnvironmentAuthority returned = {0};
            assert(helper_pass(root, invocation, &returned, &arg));
            assert(kofun_env_authority_empty(&arg) && returned.generation == generation);
            assert(kofun_env_authority_live(&returned, root, invocation));
            assert(sentinel_releases == released && env_releases == freed);
            assert(kofun_env_authority_release(&returned, root, invocation));
            break;
        }
        case EARLY:
        case NORMAL:
            n = action == EARLY ? 0 : 1;
            assert(helper_choose(root, invocation, &result, &arg, &n));
            assert(result == (action == EARLY ? 3 : 7));
            break;
        case FORWARD:
            assert(helper_forward(root, invocation, &result, &arg) && result == 2);
            break;
        case PATH_FIRST:
        case PATH_LAST:
            n = action == PATH_FIRST ? 0 : 1;
            assert(helper_byPath(root, invocation, &result, &arg, &n));
            assert(result == (action == PATH_FIRST ? 2 : 7));
            break;
        case FAIL:
            assert(!helper_fail(root, invocation, &result, &arg, &n));
            assert(kofun_failed && result == INT64_MIN);
            break;
        }
        assert(kofun_failed == failure && kofun_root_edit_borrow(root, invocation));
        assert(!kofun_env_authority_outstanding() && kofun_env_authority_empty(&arg));
        assert(!sentinel_live && sentinel_allocations == issued + 1 && sentinel_releases == released + 1);
        assert(env_live == records && env_allocations == allocated + 1 && env_releases == freed + 1);
    }
}
