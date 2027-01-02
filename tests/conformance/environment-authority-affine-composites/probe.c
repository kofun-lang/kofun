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

/* A match empties the envelope, and only the active payload is destroyed. */
static void check_match(KofunRootAuthority *root, KofunRootIdentity id) {
    int64_t n = 0;
    KofunEnvironmentAuthority authority = {0};
    KofunEnvironmentGrantResult ok = {0};
    int which = grant(&authority, root, id);
    assert(kofun_env_grant_result_ok(&ok, &authority, root, id));
    size_t from = releases;
    assert(helper_match_grant(root, id, &n, &ok) && n == 11 && kofun_env_grant_result_empty(&ok));
    destroyed(from, 1, which, 0);

    KofunEnvironmentGrantError error = {KOFUN_ENV_KEY_LIMIT, 4, 5};
    KofunEnvironmentGrantResult err = {0};
    assert(kofun_env_grant_result_err(&err, &error));
    from = releases;
    assert(helper_match_grant(root, id, &n, &err) && n == 12 && kofun_env_grant_result_empty(&err));
    destroyed(from, 0, 0, 0);

    /* A returned arm binding moves out; the unused spare is destroyed. */
    KofunEnvironmentAuthority spare = {0}, out = {0};
    which = grant(&authority, root, id);
    int unused = grant(&spare, root, id);
    assert(kofun_env_grant_result_ok(&ok, &authority, root, id));
    from = releases;
    assert(helper_keep_grant(root, id, &out, &ok, &spare));
    assert(kofun_env_authority_live(&out, root, id));
    destroyed(from, 1, unused, 0);
    assert(kofun_env_authority_release(&out, root, id));
    destroyed(from, 2, unused, which);

    which = grant(&spare, root, id);
    assert(kofun_env_grant_result_err(&err, &error));
    from = releases;
    assert(helper_keep_grant(root, id, &out, &err, &spare));
    destroyed(from, 0, 0, 0);
    assert(kofun_env_authority_release(&out, root, id));
    destroyed(from, 1, which, 0);

    KofunEnvironmentAttenuationFailure failure = {0};
    KofunEnvironmentRestrictResult restricted = {0};
    which = fill_failure(&failure, KOFUN_ENV_WOULD_WIDEN, root, id);
    assert(kofun_env_restrict_result_err(&restricted, &failure, root, id));
    from = releases;
    assert(helper_match_restrict(root, id, &n, &restricted) && n == 3);
    assert(kofun_env_restrict_result_empty(&restricted));
    destroyed(from, 1, which, 0);

    which = grant(&authority, root, id);
    assert(kofun_env_restrict_result_ok(&restricted, &authority, root, id));
    from = releases;
    assert(helper_match_restrict(root, id, &n, &restricted) && n == 13);
    destroyed(from, 1, which, 0);

    Partition p = {0};
    KofunEnvironmentPartitionResult split = {0};
    fill_partition(&p, root, id);
    assert(kofun_env_partition_result_ok(&split, &p.value, root, id));
    from = releases;
    assert(helper_match_split(root, id, &n, &split) && n == 2);
    assert(kofun_env_partition_result_empty(&split));
    destroyed(from, 2, p.remainder, p.delegated);

    which = fill_failure(&failure, KOFUN_ENV_KEY_LIMIT, root, id);
    assert(kofun_env_partition_result_err(&split, &failure, root, id));
    from = releases;
    assert(helper_match_split(root, id, &n, &split) && n == 14);
    destroyed(from, 1, which, 0);

    /* Two matches in sequence join before the second one. */
    for (int first = 0; first < 2; ++first) {
        for (int second = 0; second < 2; ++second) {
            size_t before = releases, made = granted;
            if (first) {
                fill_partition(&p, root, id);
                assert(kofun_env_partition_result_ok(&split, &p.value, root, id));
            } else {
                fill_failure(&failure, KOFUN_ENV_KEY_LIMIT, root, id);
                assert(kofun_env_partition_result_err(&split, &failure, root, id));
            }
            if (second) {
                grant(&authority, root, id);
                assert(kofun_env_grant_result_ok(&ok, &authority, root, id));
            } else {
                assert(kofun_env_grant_result_err(&ok, &error));
            }
            assert(helper_match_after(root, id, &n, &split, &ok) && n == (second ? 15 : 16));
            assert(kofun_env_partition_result_empty(&split) && kofun_env_grant_result_empty(&ok));
            assert(releases - before == granted - made);
        }
    }

    for (int first = 0; first < 2; ++first) {
        for (int second = 0; second < 2; ++second) {
            size_t before = releases, made = granted;
            KofunEnvironmentGrantResult other = {0};
            if (first) {
                grant(&authority, root, id);
                assert(kofun_env_grant_result_ok(&ok, &authority, root, id));
            } else {
                assert(kofun_env_grant_result_err(&ok, &error));
            }
            if (second) {
                grant(&spare, root, id);
                assert(kofun_env_grant_result_ok(&other, &spare, root, id));
            } else {
                assert(kofun_env_grant_result_err(&other, &error));
            }
            assert(helper_match_nested(root, id, &n, &ok, &other));
            assert(n == (first ? (second ? 17 : 18) : (second ? 19 : 20)));
            assert(kofun_env_grant_result_empty(&ok) && kofun_env_grant_result_empty(&other));
            assert(releases - before == granted - made);
        }
    }

    /* A malformed tag is refused without reading either payload. */
    which = grant(&authority, root, id);
    assert(kofun_env_grant_result_ok(&ok, &authority, root, id));
    unsigned tag = ok.tag;
    ok.tag = 7;
    from = releases;
    assert(!helper_match_grant(root, id, &n, &ok));
    destroyed(from, 0, 0, 0);
    ok.tag = tag;
    assert(kofun_env_grant_result_release(&ok, root, id));
    destroyed(from, 1, which, 0);
}

/* Each extracted field moves once; its sibling stays with the composite. */
static void check_fields(KofunRootAuthority *root, KofunRootIdentity id) {
    int64_t n = 0;
    Partition p = {0};
    fill_partition(&p, root, id);
    size_t from = releases;
    assert(helper_take_both(root, id, &n, &p.value) && n == 21);
    destroyed(from, 2, p.remainder, p.delegated);

    KofunEnvironmentAuthority out = {0};
    fill_partition(&p, root, id);
    from = releases;
    assert(helper_take_delegated(root, id, &out, &p.value));
    assert(kofun_env_authority_live(&out, root, id) && kofun_env_partition_empty(&p.value));
    destroyed(from, 1, p.remainder, 0);
    assert(kofun_env_authority_release(&out, root, id));
    destroyed(from, 2, p.remainder, p.delegated);

    /* The join of a branch that extracts and one that does not. */
    for (int64_t flag = 0; flag <= 1; ++flag) {
        fill_partition(&p, root, id);
        from = releases;
        assert(helper_take_some(root, id, &n, &p.value, &flag) && n == 22);
        assert(kofun_env_partition_empty(&p.value));
        destroyed(from, 2, flag ? p.delegated : p.remainder, flag ? p.remainder : p.delegated);
    }

    fill_partition(&p, root, id);
    from = releases;
    assert(helper_pass_field(root, id, &n, &p.value) && n == 23);
    destroyed(from, 2, p.remainder, p.delegated);

    KofunEnvironmentAttenuationFailure failure = {0};
    int which = fill_failure(&failure, KOFUN_ENV_WOULD_WIDEN, root, id);
    from = releases;
    assert(helper_original(root, id, &out, &failure) && kofun_env_failure_empty(&failure));
    destroyed(from, 0, 0, 0);
    assert(kofun_env_authority_release(&out, root, id));
    destroyed(from, 1, which, 0);

    /* The reason stays readable after its authority has left. */
    KofunEnvironmentAttenuationReason reason = {0};
    which = fill_failure(&failure, KOFUN_ENV_DUPLICATE_KEY, root, id);
    from = releases;
    assert(helper_reason_of(root, id, &reason, &failure) && reason.tag == KOFUN_ENV_DUPLICATE_KEY);
    assert(kofun_env_failure_empty(&failure));
    destroyed(from, 1, which, 0);

    KofunEnvironmentPartitionResult split = {0};
    KofunEnvironmentAuthority spare = {0};
    fill_partition(&p, root, id);
    int unused = grant(&spare, root, id);
    assert(kofun_env_partition_result_ok(&split, &p.value, root, id));
    from = releases;
    assert(helper_match_field(root, id, &out, &split, &spare));
    destroyed(from, 2, p.delegated, unused);
    assert(kofun_env_authority_release(&out, root, id));
    assert(releases == from + 3 && released[from + 2] == p.remainder);

    which = fill_failure(&failure, KOFUN_ENV_KEY_LIMIT, root, id);
    unused = grant(&spare, root, id);
    assert(kofun_env_partition_result_err(&split, &failure, root, id));
    from = releases;
    assert(helper_match_field(root, id, &out, &split, &spare));
    destroyed(from, 1, which, 0);
    assert(kofun_env_authority_release(&out, root, id));
    destroyed(from, 2, which, unused);
}

/* A tag outside the two variants, or a value left in the inactive payload, is
 * refused: the compiled helper takes nothing and destroys nothing. */
static void check_inactive(KofunRootAuthority *root, KofunRootIdentity id) {
    int64_t n = 0;
    KofunEnvironmentAuthority authority = {0};
    KofunEnvironmentGrantError error = {KOFUN_ENV_KEY_LIMIT, 4, 5};
    KofunEnvironmentGrantResult grant_err = {0};
    assert(kofun_env_grant_result_err(&grant_err, &error));
    int extra = grant(&grant_err.ok, root, id);
    size_t from = releases;
    assert(!helper_match_grant(root, id, &n, &grant_err));
    assert(!helper_hold_grant(root, id, &n, &grant_err));
    destroyed(from, 0, 0, 0);
    assert(kofun_env_authority_release(&grant_err.ok, root, id));
    assert(kofun_env_grant_result_release(&grant_err, root, id));
    destroyed(from, 1, extra, 0);

    KofunEnvironmentRestrictResult restricted = {0};
    int which = grant(&authority, root, id);
    assert(kofun_env_restrict_result_ok(&restricted, &authority, root, id));
    extra = fill_failure(&restricted.err, KOFUN_ENV_DUPLICATE_KEY, root, id);
    from = releases;
    assert(!helper_hold_restrict(root, id, &n, &restricted));
    destroyed(from, 0, 0, 0);
    assert(kofun_env_failure_release(&restricted.err, root, id));
    unsigned tag = restricted.tag;
    restricted.tag = 7;
    assert(!helper_hold_restrict(root, id, &n, &restricted));
    destroyed(from, 1, extra, 0);
    restricted.tag = tag;
    assert(kofun_env_restrict_result_release(&restricted, root, id));
    destroyed(from, 2, extra, which);

    KofunEnvironmentPartitionResult split = {0};
    KofunEnvironmentAttenuationFailure failure = {0};
    which = fill_failure(&failure, KOFUN_ENV_KEY_LIMIT, root, id);
    assert(kofun_env_partition_result_err(&split, &failure, root, id));
    Partition p = {0};
    fill_partition(&p, root, id);
    assert(kofun_env_partition_move(&split.ok, &p.value, root, id));
    from = releases;
    assert(!helper_hold_split(root, id, &n, &split));
    destroyed(from, 0, 0, 0);
    assert(kofun_env_partition_release(&split.ok, root, id));
    tag = split.tag;
    split.tag = 7;
    assert(!helper_hold_split(root, id, &n, &split));
    destroyed(from, 2, p.remainder, p.delegated);
    split.tag = tag;
    assert(kofun_env_partition_result_release(&split, root, id));
    assert(releases == from + 3 && released[from + 2] == which);
}

/* The root is not released while a composite, or one field of it, is live. */
static void check_root_order(KofunRootAuthority *root, KofunRootIdentity id) {
    Partition p = {0};
    fill_partition(&p, root, id);
    size_t from = releases;
    assert(!kofun_root_release(root, id));
    KofunEnvironmentAuthority out = {0};
    assert(helper_take_delegated(root, id, &out, &p.value));
    assert(!kofun_root_release(root, id));
    destroyed(from, 1, p.remainder, 0);
    assert(kofun_env_authority_release(&out, root, id));
    destroyed(from, 2, p.remainder, p.delegated);
    assert(!kofun_env_authority_outstanding());
}

static void probe_entry(KofunRootAuthority *root, KofunRootIdentity invocation) {
    ++entries;
    check_partition(root, invocation);
    check_failure(root, invocation);
    check_grant_result(root, invocation);
    check_restrict_result(root, invocation);
    check_partition_result(root, invocation);
    check_match(root, invocation);
    check_fields(root, invocation);
    check_inactive(root, invocation);
    check_root_order(root, invocation);
}

int main(void) {
    assert(run_product() == 0);
    assert(entries == 1 && granted == releases && !env_live && !kofun_env_authority_outstanding());
    return 0;
}
