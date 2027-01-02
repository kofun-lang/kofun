/* Supply test payloads to the compiled entry and drive each composite through
 * its compiled helpers. Every authority must be destroyed exactly once. */
#include <assert.h>
#include <stdlib.h>
#include <stddef.h>
#include <string.h>

static size_t env_live;

static void *count_alloc(size_t n) {
    void *p = malloc(n);
    if (p) ++env_live;
    return p;
}

static void count_free(void *p) {
    if (p) { assert(env_live); --env_live; free(p); }
}

#define main run_product
#include "product.c"
#undef main

static int payloads[256], released[256];
static size_t granted, releases, entries;

static void destroy(void *payload) { released[releases++] = *(int *)payload; }

static int grant(KofunEnvironmentAuthority *slot, KofunRootAuthority *root, KofunRootIdentity id) {
    assert(granted < 256);
    payloads[granted] = (int)granted;
    void *p = &payloads[granted];
    assert(kofun_env_authority_new(slot, root, id, &p, destroy) && !p);
    return (int)granted++;
}

/* The authorities named here were destroyed since `from`, in this order. */
static void destroyed(size_t from, size_t count, int first, int second) {
    assert(releases == from + count);
    if (count > 0) assert(released[from] == first);
    if (count > 1) assert(released[from + 1] == second);
}

typedef struct { KofunEnvironmentPartition value; int delegated, remainder; } Partition;

/* A partition is built in place: its two fields are the owner slots. */
static void fill_partition(Partition *p, KofunRootAuthority *root, KofunRootIdentity id) {
    KofunEnvironmentAuthority delegated = {0}, remainder = {0};
    p->delegated = grant(&delegated, root, id);
    p->remainder = grant(&remainder, root, id);
    assert(kofun_env_partition_new(&p->value, &delegated, &remainder, root, id));
    assert(kofun_env_authority_empty(&delegated) && kofun_env_authority_empty(&remainder));
}

static void check_partition(KofunRootAuthority *root, KofunRootIdentity id) {
    Partition p = {0};
    fill_partition(&p, root, id);
    size_t from = releases;

    KofunEnvironmentPartition moved = {0};
    assert(helper_pass_partition(root, id, &moved, &p.value));
    assert(kofun_env_partition_empty(&p.value) && kofun_env_partition_live(&moved, root, id));
    destroyed(from, 0, 0, 0);

    int64_t n = 0;
    assert(!helper_hold_partition(root, id, &n, &p.value));
    destroyed(from, 0, 0, 0);

    assert(helper_relay_partition(root, id, &n, &moved) && n == 2);
    assert(kofun_env_partition_empty(&moved));
    destroyed(from, 2, p.remainder, p.delegated);

    for (int64_t flag = 0; flag <= 1; ++flag) {
        Partition q = {0};
        fill_partition(&q, root, id);
        from = releases;
        assert(helper_sometimes_pass(root, id, &n, &q.value, &flag) && n == (flag ? 7 : 8));
        assert(kofun_env_partition_empty(&q.value));
        destroyed(from, 2, q.remainder, q.delegated);
    }

    /* A borrow leaves the owner with its authorities. */
    Partition r = {0};
    fill_partition(&r, root, id);
    from = releases;
    assert(helper_read_partition(root, id, &n, &r.value) && n == 9);
    assert(kofun_env_partition_live(&r.value, root, id));
    destroyed(from, 0, 0, 0);

    /* An occupied output is refused. The callee owns what it took, so it
     * destroys that; the occupant is not touched. */
    Partition s = {0};
    fill_partition(&s, root, id);
    from = releases;
    assert(!helper_pass_partition(root, id, &r.value, &s.value));
    assert(kofun_env_partition_live(&r.value, root, id) && kofun_env_partition_empty(&s.value));
    destroyed(from, 2, s.remainder, s.delegated);

    from = releases;
    assert(helper_hold_partition(root, id, &n, &r.value) && n == 2);
    destroyed(from, 2, r.remainder, r.delegated);

    /* The constructor changes nothing when it refuses. */
    KofunEnvironmentAuthority one = {0}, empty = {0};
    KofunEnvironmentPartition none = {0};
    int only = grant(&one, root, id);
    from = releases;
    assert(!kofun_env_partition_new(&none, &one, &one, root, id));
    assert(!kofun_env_partition_new(&none, &one, &empty, root, id));
    assert(kofun_env_partition_empty(&none) && kofun_env_authority_live(&one, root, id));
    destroyed(from, 0, 0, 0);
    assert(kofun_env_authority_release(&one, root, id));
    destroyed(from, 1, only, 0);
}

static int fill_failure(KofunEnvironmentAttenuationFailure *f, unsigned tag,
        KofunRootAuthority *root, KofunRootIdentity id) {
    KofunEnvironmentAuthority authority = {0};
    KofunEnvironmentAttenuationReason reason = {tag, 0, 0};
    int which = grant(&authority, root, id);
    assert(kofun_env_failure_new(f, &authority, &reason, root, id));
    assert(kofun_env_authority_empty(&authority));
    return which;
}

static void check_failure(KofunRootAuthority *root, KofunRootIdentity id) {
    KofunEnvironmentAttenuationFailure f = {0}, moved = {0};
    int which = fill_failure(&f, KOFUN_ENV_WOULD_WIDEN, root, id);
    size_t from = releases;
    assert(helper_pass_failure(root, id, &moved, &f));
    assert(kofun_env_failure_empty(&f) && moved.reason.tag == KOFUN_ENV_WOULD_WIDEN);
    destroyed(from, 0, 0, 0);
    int64_t n = 0;
    assert(helper_hold_failure(root, id, &n, &moved) && n == 3 && kofun_env_failure_empty(&moved));
    destroyed(from, 1, which, 0);

    /* An invalid reason never takes the authority. */
    KofunEnvironmentAuthority kept = {0};
    KofunEnvironmentAttenuationReason bad = {0, 0, 0};
    int held = grant(&kept, root, id);
    from = releases;
    assert(!kofun_env_failure_new(&f, &kept, &bad, root, id));
    assert(kofun_env_failure_empty(&f) && kofun_env_authority_live(&kept, root, id));
    assert(kofun_env_authority_release(&kept, root, id));
    destroyed(from, 1, held, 0);
}

static void check_grant_result(KofunRootAuthority *root, KofunRootIdentity id) {
    KofunEnvironmentGrantResult ok = {0}, moved = {0};
    KofunEnvironmentAuthority authority = {0};
    int which = grant(&authority, root, id);
    assert(kofun_env_grant_result_ok(&ok, &authority, root, id));
    size_t from = releases;
    assert(helper_pass_grant(root, id, &moved, &ok));
    assert(kofun_env_grant_result_empty(&ok) && moved.tag == KOFUN_ENV_OK);
    destroyed(from, 0, 0, 0);
    int64_t n = 0;
    assert(helper_hold_grant(root, id, &n, &moved) && n == 4);
    destroyed(from, 1, which, 0);

    KofunEnvironmentGrantError error = {KOFUN_ENV_KEY_LIMIT, 4, 5};
    KofunEnvironmentGrantResult err = {0}, kept = {0};
    assert(kofun_env_grant_result_err(&err, &error));
    from = releases;
    assert(helper_pass_grant(root, id, &kept, &err) && kept.tag == KOFUN_ENV_ERR);
    assert(kept.err.limit == 4 && kept.err.actual == 5 && kofun_env_grant_result_empty(&err));
    assert(helper_hold_grant(root, id, &n, &kept) && kofun_env_grant_result_empty(&kept));
    destroyed(from, 0, 0, 0);
}

static void check_restrict_result(KofunRootAuthority *root, KofunRootIdentity id) {
    KofunEnvironmentRestrictResult ok = {0}, moved = {0};
    KofunEnvironmentAuthority authority = {0};
    int which = grant(&authority, root, id);
    assert(kofun_env_restrict_result_ok(&ok, &authority, root, id));
    size_t from = releases;
    assert(helper_pass_restrict(root, id, &moved, &ok) && moved.tag == KOFUN_ENV_OK);
    int64_t n = 0;
    assert(helper_hold_restrict(root, id, &n, &moved) && n == 5);
    assert(kofun_env_restrict_result_empty(&moved));
    destroyed(from, 1, which, 0);

    /* The error arm gives the original authority back with its reason. */
    KofunEnvironmentAttenuationFailure failure = {0};
    which = fill_failure(&failure, KOFUN_ENV_DUPLICATE_KEY, root, id);
    KofunEnvironmentRestrictResult err = {0}, kept = {0};
    assert(kofun_env_restrict_result_err(&err, &failure, root, id));
    from = releases;
    assert(helper_pass_restrict(root, id, &kept, &err) && kept.tag == KOFUN_ENV_ERR);
    assert(kept.err.reason.tag == KOFUN_ENV_DUPLICATE_KEY && kofun_env_restrict_result_empty(&err));
    assert(helper_hold_restrict(root, id, &n, &kept));
    destroyed(from, 1, which, 0);
}

static void check_partition_result(KofunRootAuthority *root, KofunRootIdentity id) {
    Partition p = {0};
    fill_partition(&p, root, id);
    KofunEnvironmentPartitionResult ok = {0}, moved = {0};
    assert(kofun_env_partition_result_ok(&ok, &p.value, root, id));
    size_t from = releases;
    assert(helper_pass_split(root, id, &moved, &ok) && moved.tag == KOFUN_ENV_OK);
    assert(kofun_env_partition_result_empty(&ok));
    int64_t n = 0;
    assert(helper_hold_split(root, id, &n, &moved) && n == 6);
    destroyed(from, 2, p.remainder, p.delegated);

    KofunEnvironmentAttenuationFailure failure = {0};
    int which = fill_failure(&failure, KOFUN_ENV_KEY_LIMIT, root, id);
    KofunEnvironmentPartitionResult err = {0}, kept = {0};
    assert(kofun_env_partition_result_err(&err, &failure, root, id));
    from = releases;
    assert(helper_pass_split(root, id, &kept, &err) && kept.tag == KOFUN_ENV_ERR);
    assert(helper_hold_split(root, id, &n, &kept) && kofun_env_partition_result_empty(&kept));
    destroyed(from, 1, which, 0);
}

static void probe_entry(KofunRootAuthority *root, KofunRootIdentity invocation) {
    ++entries;
    check_partition(root, invocation);
    check_failure(root, invocation);
    check_grant_result(root, invocation);
    check_restrict_result(root, invocation);
    check_partition_result(root, invocation);
}

int main(void) {
    assert(run_product() == 0);
    assert(entries == 1 && granted == releases && !env_live && !kofun_env_authority_outstanding());
    return 0;
}
