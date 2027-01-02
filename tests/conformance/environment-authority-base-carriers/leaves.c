/* Included after the instrumented Stage 2 product. These are carrier fixtures,
 * including byte sequences that a future parser might never produce. */
#include <assert.h>

static void expect_key(const KofunEnvironmentKey *key, const unsigned char *bytes, size_t n) {
    assert(kofun_env_key_valid(key) && key->len == n);
    assert(!n || memcmp(key->bytes, bytes, n) == 0);
}

static void check_keys(void) {
    unsigned char bytes[255];
    for (size_t i = 0; i < sizeof bytes; ++i) bytes[i] = (unsigned char)(255 - i);
    bytes[2] = 0;
    const size_t sizes[] = {0, 1, 254, 255};
    for (size_t i = 0; i < sizeof sizes / sizeof *sizes; ++i) {
        size_t n = sizes[i];
        KofunEnvironmentKey key = {0}, copy = {0}, moved = {0}, extracted = {0};
        assert(!kofun_env_key_init(&key, NULL, 1));
        assert(!kofun_env_key_init(&key, bytes, 256));
        assert(!kofun_env_key_init(&key, bytes, SIZE_MAX));
        assert(kofun_env_key_init(&key, n ? bytes : NULL, n));
        assert(!kofun_env_key_init(&key, NULL, 0));
        assert(kofun_env_key_clone(&copy, &key));
        assert(!kofun_env_key_move(&copy, &key));
        assert(kofun_env_key_move(&moved, &copy));
        assert(!kofun_env_key_valid(&copy));
        assert(kofun_env_key_init(&copy, moved.bytes, moved.len));
        expect_key(&copy, bytes, n);
        assert(kofun_env_key_drop(&moved));

        KofunEnvironmentKeyResult result = {0}, bound = {0}, returned = {0};
        KofunInvalidEnvironmentKey err = {KOFUN_ENV_INVALID_KEY}, out = {0};
        assert(!kofun_env_key_result_ok(&result, &moved));
        assert(kofun_env_key_result_ok(&result, &key));
        assert(!kofun_env_key_result_err(&result, &err));
        result.err = err;
        assert(kofun_env_key_result_clone(&bound, &result));
        assert(bound.tag == KOFUN_ENV_OK && !bound.err.tag);
        assert(!kofun_env_key_result_move(&bound, &result));
        assert(kofun_env_key_result_move(&returned, &bound) && !bound.tag);
        assert(!kofun_env_key_result_take_err(&out, &returned) && !out.tag);
        assert(!kofun_env_key_result_take_ok(&key, &returned));
        assert(kofun_env_key_result_take_ok(&extracted, &returned) && !returned.tag);
        assert(!kofun_env_key_result_take_ok(&moved, &returned));
        expect_key(&extracted, bytes, n);
        assert(kofun_env_key_result_drop(&result));
        assert(kofun_env_key_result_err(&result, &err));
        result.ok = key;
        assert(kofun_env_key_result_clone(&bound, &result));
        assert(bound.tag == KOFUN_ENV_ERR && !bound.ok.tag);
        assert(kofun_env_key_result_move(&returned, &bound) && !bound.tag);
        assert(!kofun_env_key_result_take_ok(&moved, &returned) && !moved.tag);
        assert(!kofun_env_key_result_take_err(&err, &returned));
        assert(kofun_env_key_result_take_err(&out, &returned) && !returned.tag);
        assert(out.tag == KOFUN_ENV_INVALID_KEY && kofun_env_invalid_drop(&out));
        assert(kofun_env_invalid_move(&out, &err) && !err.tag);
        assert(!kofun_env_key_result_err(&returned, &err));
        assert(kofun_env_key_result_drop(&result));
        assert(kofun_env_key_result_drop(&returned));
    }
    KofunEnvironmentKeyResult bad = {0}, dst = {0};
    KofunEnvironmentKey out_key = {0};
    KofunInvalidEnvironmentKey out_err = {0};
    const unsigned tags[] = {0, KOFUN_ENV_OK, KOFUN_ENV_ERR, KOFUN_ENV_SOME, ~0u};
    for (size_t i = 0; i < sizeof tags / sizeof *tags; ++i) {
        bad.tag = tags[i];
        bad.ok.tag = KOFUN_ENV_LIVE;
        bad.ok.len = 256;
        bad.err.tag = KOFUN_ENV_INVALID_ENCODING;
        assert(!kofun_env_key_result_valid(&bad));
        assert(!kofun_env_key_result_clone(&dst, &bad));
        assert(!kofun_env_key_result_move(&dst, &bad));
        assert(!kofun_env_key_result_take_ok(&out_key, &bad));
        assert(!kofun_env_key_result_take_err(&out_err, &bad));
        assert(!dst.tag && !out_key.tag && !out_err.tag && bad.tag == tags[i]);
        if (bad.tag) assert(!kofun_env_key_result_drop(&bad));
    }
}

static void check_environment_errors(void) {
    const unsigned tags[] = {KOFUN_ENV_DUPLICATE_KEY, KOFUN_ENV_KEY_LIMIT, KOFUN_ENV_WOULD_WIDEN};
    for (size_t i = 0; i < sizeof tags / sizeof *tags; ++i) {
        size_t limit = i == 1 ? 256 : 0, actual = i == 1 ? SIZE_MAX : 0;
        KofunEnvironmentGrantError grant = {tags[i], limit, actual}, copy = {0}, out = {0};
        if (i < 2) {
            assert(kofun_env_grant_clone(&copy, &grant));
            assert(!kofun_env_grant_move(&copy, &grant));
            assert(kofun_env_grant_move(&out, &copy) && !copy.tag);
            assert(out.tag == tags[i] && out.limit == limit && out.actual == actual);
            assert(kofun_env_grant_drop(&out) && !out.tag);
        } else {
            assert(!kofun_env_grant_valid(&grant));
            assert(!kofun_env_grant_clone(&copy, &grant));
        }
        KofunEnvironmentAttenuationReason reason = {tags[i], limit, actual}, next = {0}, moved = {0};
        assert(kofun_env_reason_clone(&next, &reason));
        assert(!kofun_env_reason_move(&next, &reason));
        assert(kofun_env_reason_move(&moved, &next) && !next.tag);
        assert(moved.tag == tags[i] && moved.limit == limit && moved.actual == actual);
        assert(kofun_env_reason_drop(&moved) && !moved.tag);
    }
    const unsigned bad_tags[] = {0, KOFUN_ENV_LIVE, KOFUN_ENV_ERR, ~0u};
    for (size_t i = 0; i < sizeof bad_tags / sizeof *bad_tags; ++i) {
        unsigned tag = bad_tags[i];
        assert(!kofun_env_invalid_valid(&(KofunInvalidEnvironmentKey){tag}));
        assert(!kofun_env_grant_valid(&(KofunEnvironmentGrantError){tag, 0, 0}));
        assert(!kofun_env_reason_valid(&(KofunEnvironmentAttenuationReason){tag, 0, 0}));
        assert(!kofun_env_read_error_valid(&(KofunEnvironmentReadError){tag}));
    }
    assert(!kofun_env_grant_valid(&(KofunEnvironmentGrantError){KOFUN_ENV_DUPLICATE_KEY, 1, 0}));
    assert(!kofun_env_reason_valid(&(KofunEnvironmentAttenuationReason){KOFUN_ENV_WOULD_WIDEN, 0, 1}));
}

static void check_list_size(const KofunEnvironmentKey *items, size_t n) {
    const size_t live = env_live, attempts = env_attempts;
    KofunEnvironmentKeyList list = {0}, copy = {0}, moved = {0};
    if (n) {
        env_fail_at = env_attempts + 1;
        assert(!kofun_env_list_init(&list, items, n));
        assert(!list.tag && !list.items && !list.len && env_live == live);
        env_fail_at = 0;
    }
    assert(kofun_env_list_init(&list, n ? items : NULL, n));
    assert(kofun_env_list_valid(&list) && list.len == n);
    assert(!kofun_env_list_init(&list, NULL, 0));
    assert(!kofun_env_list_move(&list, &list));
    KofunEnvironmentKey *storage = list.items;
    if (n) {
        env_fail_at = env_attempts + 1;
        assert(!kofun_env_list_clone(&copy, &list));
        assert(!copy.tag && !copy.items && !copy.len);
        assert(list.items == storage && list.len == n && env_live == live + 1);
        env_fail_at = 0;
    }
    assert(kofun_env_list_clone(&copy, &list) && copy.len == n);
    assert(!kofun_env_list_move(&list, &copy));
    assert(!kofun_env_list_clone(&copy, &list));
    assert(kofun_env_list_move(&moved, &list) && moved.items == storage && moved.len == n);
    assert(!list.tag && !list.items && !list.len && !kofun_env_list_valid(&list));
    assert(!kofun_env_list_clone(&list, &list));
    assert(kofun_env_list_drop(&list));
    if (n) {
        assert(storage != items && copy.items != storage && copy.items != items);
        assert(env_live == live + 2 && env_attempts == attempts + 4);
        for (size_t i = 0; i < n; ++i) {
            expect_key(&moved.items[i], items[i].bytes, items[i].len);
            expect_key(&copy.items[i], items[i].bytes, items[i].len);
        }
        moved.items[n - 1].bytes[0] ^= 1;
        expect_key(&copy.items[n - 1], items[n - 1].bytes, items[n - 1].len);
    } else {
        assert(!storage && !copy.items && env_attempts == attempts);
    }
    assert(kofun_env_list_drop(&copy) && kofun_env_list_drop(&moved));
    assert(kofun_env_list_drop(&moved) && env_live == live);
}

static void check_lists(void) {
    enum { LARGE = 1025 };
    KofunEnvironmentKey items[LARGE] = {0};
    for (size_t i = 0; i < LARGE; ++i) {
        const unsigned char identity[] = {(unsigned char)(i >> 8), (unsigned char)i, 0, 'x'};
        assert(kofun_env_key_init(&items[i], identity, 2 + i % 3));
    }
    const size_t sizes[] = {0, 1, 256, 257, LARGE};
    for (size_t i = 0; i < sizeof sizes / sizeof *sizes; ++i) check_list_size(items, sizes[i]);
    KofunEnvironmentKeyList list = {0}, dst = {0};
    size_t attempts = env_attempts, live = env_live;
    assert(!kofun_env_list_init(&list, items, SIZE_MAX / sizeof *items + 1));
    assert(!kofun_env_list_init(&list, NULL, 1));
    assert(!list.tag && env_attempts == attempts);
    items[256].len = 256;
    assert(!kofun_env_list_init(&list, items, 257));
    assert(!list.tag && !list.items && env_live == live);
    items[256] = items[0];
    for (unsigned i = 0; i < 256; ++i) {
        assert(kofun_env_list_init(&list, items, 257));
        expect_key(&list.items[256], items[0].bytes, items[0].len);
        assert(kofun_env_list_drop(&list) && env_live == live);
    }
    assert(kofun_env_list_init(&list, items, 1));
    list.len = 0;
    assert(!kofun_env_list_valid(&list) && !kofun_env_list_clone(&dst, &list));
    list.len = SIZE_MAX;
    assert(!kofun_env_list_move(&dst, &list) && !kofun_env_list_drop(&list));
    list.len = 1;
    list.tag = ~0u;
    assert(!kofun_env_list_clone(&dst, &list) && !kofun_env_list_drop(&list));
    assert(!dst.tag && env_live == live + 1);
    list.tag = KOFUN_ENV_LIVE;
    assert(kofun_env_list_drop(&list) && env_live == live);
}

static void expect_text(const KofunEnvironmentText *v, const char *bytes, size_t len) {
    assert(kofun_env_text_valid(v) && v->len == len && v->data[len] == 0);
    assert(!len || memcmp(v->data, bytes, len) == 0);
}

static void check_some(const char *bytes, size_t n) {
    size_t live = env_live;
    KofunOptionText option = {0}, copy = {0}, taken = {0};
    KofunEnvironmentReadResult result = {0}, clone = {0}, returned = {0};
    KofunEnvironmentText text = {0}, extra = {0};
    KofunEnvironmentReadError error = {0};
    env_fail_at = env_attempts + 1;
    assert(!kofun_env_option_some(&option, bytes, n) && !option.tag && env_live == live);
    env_fail_at = 0;
    assert(kofun_env_option_some(&option, bytes, n));
    assert(option.tag == KOFUN_ENV_SOME && !kofun_env_option_none(&option));
    assert(!kofun_env_option_move(&option, &option));
    char *original = option.some.data;
    env_fail_at = env_attempts + 1;
    assert(!kofun_env_option_clone(&copy, &option) && !copy.tag && option.some.data == original);
    env_fail_at = 0;
    assert(kofun_env_option_clone(&copy, &option) && copy.some.data != original);
    expect_text(&copy.some, bytes, n);
    assert(kofun_env_option_drop(&copy) && kofun_env_option_drop(&copy));
    assert(kofun_env_read_result_ok(&result, &option) && !option.tag);
    assert(kofun_env_option_drop(&option) && env_live == live + 1);
    assert(result.tag == KOFUN_ENV_OK && result.ok.some.data == original);
    assert(!kofun_env_read_result_move(&result, &result));
    env_fail_at = env_attempts + 1;
    assert(!kofun_env_read_result_clone(&clone, &result));
    assert(!clone.tag && result.ok.some.data == original && env_live == live + 1);
    env_fail_at = 0;
    assert(kofun_env_read_result_clone(&clone, &result) && clone.ok.some.data != original);
    assert(!kofun_env_read_result_move(&clone, &result));
    assert(!kofun_env_read_result_clone(&clone, &result));
    expect_text(&clone.ok.some, bytes, n);
    assert(kofun_env_read_result_drop(&clone) && env_live == live + 1);
    assert(kofun_env_read_result_move(&returned, &result) && !result.tag);
    assert(!kofun_env_read_result_move(&clone, &result) && !clone.tag);
    assert(kofun_env_read_result_drop(&result) && env_live == live + 1);
    assert(!kofun_env_read_result_take_err(&error, &returned) && !error.tag);
    assert(kofun_env_option_none(&copy));
    assert(!kofun_env_read_result_take_ok(&copy, &returned) && copy.tag == KOFUN_ENV_NONE);
    assert(!kofun_env_read_result_ok(&returned, &copy) && copy.tag == KOFUN_ENV_NONE);
    assert(kofun_env_option_drop(&copy));
    assert(kofun_env_read_result_take_ok(&taken, &returned) && !returned.tag);
    assert(!kofun_env_read_result_take_ok(&copy, &returned));
    assert(kofun_env_read_result_drop(&returned));
    assert(kofun_env_option_take_some(&text, &taken) && !taken.tag);
    assert(!kofun_env_option_take_some(&extra, &taken));
    assert(kofun_env_option_drop(&taken) && text.data == original && env_live == live + 1);
    expect_text(&text, bytes, n);
    env_fail_at = env_attempts + 1;
    assert(!kofun_env_text_clone(&extra, &text) && !extra.tag && text.data == original);
    env_fail_at = 0;
    assert(kofun_env_text_clone(&extra, &text) && extra.data != original);
    assert(!kofun_env_text_move(&extra, &text) && text.data == original);
    assert(kofun_env_text_drop(&text) && kofun_env_text_drop(&text));
    expect_text(&extra, bytes, n);
    assert(kofun_env_text_drop(&extra) && env_live == live);
}

static void check_inactive_text(void) {
    size_t live = env_live, attempts = env_attempts;
    KofunOptionText slot = {0}, option = {0}, none = {0};
    KofunEnvironmentText text = {0};
    KofunEnvironmentReadResult result = {0}, copy = {0}, moved = {0};
    KofunEnvironmentReadError out = {0};
    assert(!kofun_env_option_some(&slot, "x", SIZE_MAX));
    assert(!kofun_env_option_some(&slot, NULL, 1) && env_attempts == attempts);
    assert(kofun_env_option_some(&slot, "live", 4));
    const size_t releases = env_releases;
    /* Give inactive slots the address of a different live owner. */
    assert(kofun_env_option_none(&none));
    none.some = slot.some;
    assert(!kofun_env_option_take_some(&text, &none));
    assert(kofun_env_option_clone(&option, &none) && !option.some.data);
    assert(kofun_env_option_drop(&option) && kofun_env_option_drop(&none));
    assert(kofun_env_option_none(&none) && kofun_env_read_result_ok(&result, &none));
    result.ok.some = slot.some;
    assert(kofun_env_read_result_clone(&copy, &result) && !copy.ok.some.data);
    assert(kofun_env_read_result_move(&moved, &copy) && !copy.tag);
    assert(kofun_env_read_result_take_ok(&option, &moved) && option.tag == KOFUN_ENV_NONE);
    assert(kofun_env_option_drop(&option) && kofun_env_read_result_drop(&result));
    const unsigned tags[] = {KOFUN_ENV_UNAUTHORIZED_KEY, KOFUN_ENV_INVALID_ENCODING};
    for (size_t i = 0; i < sizeof tags / sizeof *tags; ++i) {
        KofunEnvironmentReadError err = {tags[i]}, bound = {0};
        assert(kofun_env_read_result_err(&result, &err));
        result.ok = slot;
        assert(!kofun_env_read_result_take_ok(&option, &result) && !option.tag);
        assert(kofun_env_read_result_clone(&copy, &result));
        assert(copy.tag == KOFUN_ENV_ERR && !copy.ok.tag);
        assert(kofun_env_read_result_move(&moved, &copy) && !copy.tag);
        assert(!kofun_env_read_result_take_err(&err, &moved));
        assert(kofun_env_read_result_take_err(&bound, &moved) && !moved.tag);
        assert(kofun_env_read_error_move(&out, &bound) && out.tag == tags[i] && !bound.tag);
        assert(kofun_env_read_error_drop(&out) && kofun_env_read_result_drop(&result));
    }
    const unsigned bad_tags[] = {0, KOFUN_ENV_NONE, ~0u};
    for (size_t i = 0; i < sizeof bad_tags / sizeof *bad_tags; ++i) {
        result.tag = bad_tags[i];
        result.ok = slot;
        result.err.tag = KOFUN_ENV_UNAUTHORIZED_KEY;
        assert(!kofun_env_read_result_valid(&result));
        assert(!kofun_env_read_result_take_ok(&option, &result));
        assert(!kofun_env_read_result_take_err(&out, &result));
        assert(!kofun_env_read_result_clone(&copy, &result));
        assert(!kofun_env_read_result_move(&moved, &result));
        assert(!copy.tag && !moved.tag && !option.tag && !out.tag && result.tag == bad_tags[i]);
        assert(kofun_env_read_result_drop(&result) == (bad_tags[i] == 0));
    }
    result.tag = KOFUN_ENV_ERR;
    result.err.tag = ~0u;
    assert(!kofun_env_read_result_clone(&copy, &result) && !kofun_env_read_result_drop(&result));
    result.tag = KOFUN_ENV_OK;
    result.ok.tag = ~0u;
    assert(!kofun_env_option_drop(&result.ok) && !kofun_env_read_result_drop(&result));
    assert(!kofun_env_read_result_take_ok(&option, &result));
    result.ok.tag = KOFUN_ENV_SOME;
    result.ok.some.len = SIZE_MAX;
    assert(!kofun_env_option_take_some(&text, &result.ok));
    assert(!kofun_env_read_result_valid(&result) && !kofun_env_read_result_drop(&result));
    assert(env_attempts == attempts + 1 && env_releases == releases && env_live == live + 1);
    expect_text(&slot.some, "live", 4);
    assert(kofun_env_option_drop(&slot) && env_live == live);
}

/* Reuse the same slots in a reproducible order. A nonzero model value owns
 * one Text. Failure, self-transfer and occupied destinations leave it alone. */
static void check_read_sequences(void) {
    enum { SLOTS = 7 };
    KofunEnvironmentReadResult slots[SLOTS] = {0};
    char model[SLOTS] = {0};
    uint32_t seed = UINT32_C(1541);
    const size_t live = env_live;
    for (size_t step = 0; step < 4096; ++step) {
        seed = seed * UINT32_C(1664525) + UINT32_C(1013904223);
        size_t a = seed % SLOTS, b = (seed >> 8) % SLOTS;
        KofunOptionText option = {0};
        KofunEnvironmentText text = {0};
        bool allowed = model[a] && !model[b];
        switch ((seed >> 16) % 5) {
        case 0: {
            char byte = (char)('a' + seed % 26);
            assert(kofun_env_option_some(&option, &byte, 1));
            assert(kofun_env_read_result_ok(&slots[a], &option) == !model[a]);
            if (!model[a]) model[a] = byte;
            else expect_text(&option.some, &byte, 1);
            assert(kofun_env_option_drop(&option));
            break;
        }
        case 1:
            assert(kofun_env_read_result_move(&slots[b], &slots[a]) == allowed);
            if (allowed) { model[b] = model[a]; model[a] = 0; }
            break;
        case 2:
            if (allowed && seed % 2) {
                env_fail_at = env_attempts + 1;
                assert(!kofun_env_read_result_clone(&slots[b], &slots[a]));
                env_fail_at = 0;
            }
            assert(kofun_env_read_result_clone(&slots[b], &slots[a]) == allowed);
            if (allowed) model[b] = model[a];
            break;
        case 3:
            assert(kofun_env_read_result_take_ok(&option, &slots[a]) == (model[a] != 0));
            if (model[a]) {
                assert(kofun_env_option_take_some(&text, &option));
                expect_text(&text, &model[a], 1);
                assert(kofun_env_text_drop(&text));
                model[a] = 0;
            }
            break;
        default:
            assert(kofun_env_read_result_drop(&slots[a]));
            model[a] = 0;
        }
        size_t expected = live;
        for (size_t i = 0; i < SLOTS; ++i) {
            if (model[i]) {
                assert(slots[i].tag == KOFUN_ENV_OK && slots[i].ok.tag == KOFUN_ENV_SOME);
                expect_text(&slots[i].ok.some, &model[i], 1);
                ++expected;
            } else assert(!slots[i].tag);
        }
        assert(env_live == expected);
    }
    for (size_t i = 0; i < SLOTS; ++i) assert(kofun_env_read_result_drop(&slots[i]));
    assert(env_live == live);
}

static int check_leaves(void) {
    const size_t live = env_live, allocations = env_allocations, releases = env_releases;
    assert(!env_fail_at);
    check_keys();
    check_environment_errors();
    check_lists();
    check_some(NULL, 0);
    check_some("value", 5);
    char payload[513];
    for (size_t i = 0; i < sizeof payload; ++i) payload[i] = (char)(i % 127);
    check_some(payload, sizeof payload);
    check_inactive_text();
    check_read_sequences();
    assert(!env_fail_at && env_live == live && env_allocations - allocations == env_releases - releases);
    return 0;
}

/* Call the actual generated functions during a live root invocation. A value
 * parameter survives a failed copy. A take parameter has already transferred
 * when a nested call fails, so the callee must reclaim it. */
static void check_list_calls(KofunRootAuthority *root, KofunRootIdentity invocation) {
    enum { LENGTH = 513 };
    KofunEnvironmentKey keys[LENGTH] = {0};
    for (size_t i = 0; i < LENGTH; ++i) {
        unsigned char bytes[] = {(unsigned char)(i >> 8), 0, (unsigned char)i};
        assert(kofun_env_key_init(&keys[i], bytes, sizeof bytes));
    }
    const size_t live = env_live, sizes[] = {0, 1, 256, 257, LENGTH};
    for (size_t i = 0; i < sizeof sizes / sizeof *sizes; ++i) {
        size_t n = sizes[i];
        KofunEnvironmentKeyList input = {0}, copy = {0}, output = {0};
        assert(kofun_env_list_init(&input, keys, n));
        KofunEnvironmentKey *owner = input.items;
        /* Fail both the parameter copy and the local binding inside copyKeys. */
        for (size_t nth = 1; n && nth <= 2; ++nth) {
            env_fail_at = env_attempts + nth;
            assert(!helper_copyKeys(root, invocation, &copy, &input));
            assert(env_attempts == env_fail_at && env_live == live + 1);
            assert(!copy.tag && input.items == owner && input.len == n);
            env_fail_at = 0;
            assert(kofun_env_list_clone(&copy, &input));
            env_fail_at = env_attempts + nth;
            assert(!helper_allKeys(root, invocation, &output, &copy));
            assert(env_attempts == env_fail_at && env_live == live + 1);
            assert(!copy.tag && !output.tag);
            env_fail_at = 0;
        }
        assert(helper_copyKeys(root, invocation, &copy, &input));
        assert(input.items == owner && input.len == n && copy.len == n && (!n || copy.items != owner));
        assert(helper_allKeys(root, invocation, &output, &copy) && !copy.tag);
        assert(output.len == n && (!n || output.items != owner));
        for (size_t j = 0; j < n; ++j) {
            expect_key(&input.items[j], keys[j].bytes, keys[j].len);
            expect_key(&output.items[j], keys[j].bytes, keys[j].len);
        }
        int64_t count = -1;
        assert(helper_countKeys(root, invocation, &count, &output));
        assert(!output.tag && count == (int64_t)n);
        assert(kofun_env_list_drop(&input) && env_live == live);
    }
}

static void check_read_calls(KofunRootAuthority *root, KofunRootIdentity invocation) {
    const size_t live = env_live;
    const unsigned variants[] = {KOFUN_ENV_NONE, KOFUN_ENV_SOME, KOFUN_ENV_SOME,
        KOFUN_ENV_UNAUTHORIZED_KEY, KOFUN_ENV_INVALID_ENCODING};
    for (size_t i = 0; i < sizeof variants / sizeof *variants; ++i) {
        KofunEnvironmentReadResult result = {0}, returned = {0};
        unsigned tag = variants[i];
        const bool some = tag == KOFUN_ENV_SOME, ok = some || tag == KOFUN_ENV_NONE;
        const char bytes[] = "a\0b";
        const size_t n = i == 2 ? sizeof bytes - 1 : 0;
        if (ok) {
            KofunOptionText option = {0}, copy = {0};
            if (some) {
                assert(kofun_env_option_some(&option, bytes, n));
                env_fail_at = env_attempts + 1;
                assert(!helper_opt(root, invocation, &copy, &option));
                assert(!copy.tag && env_live == live + 1 && env_attempts == env_fail_at);
                env_fail_at = 0;
            } else assert(kofun_env_option_none(&option));
            assert(helper_opt(root, invocation, &copy, &option));
            assert(option.tag == tag && copy.tag == tag);
            if (some) assert(option.some.data != copy.some.data);
            assert(kofun_env_option_drop(&option) && kofun_env_read_result_ok(&result, &copy));
        } else {
            KofunEnvironmentReadError err = {tag}, out = {0};
            assert(helper_readError(root, invocation, &out, &err));
            assert(err.tag == tag && out.tag == tag && kofun_env_read_result_err(&result, &out));
        }
        char *owner = some ? result.ok.some.data : NULL;
        int64_t seen = -1;
        for (size_t nth = 1; some && nth <= 2; ++nth) {
            env_fail_at = env_attempts + nth;
            assert(!helper_peek(root, invocation, &seen, &result));
            assert(env_attempts == env_fail_at && seen == -1 && env_live == live + 1);
            assert(result.ok.some.data == owner);
            env_fail_at = 0;
        }
        assert(helper_peek(root, invocation, &seen, &result) && seen == (ok ? 17 : 23));
        for (int64_t divisor = 0; divisor <= 3; divisor += 3) {
            KofunEnvironmentReadResult unused = {0};
            assert(kofun_env_read_result_clone(&unused, &result));
            assert(helper_unused(root, invocation, &seen, &unused, &divisor));
            assert(!unused.tag && seen == (divisor ? 4 : 33) && env_live == live + some);
        }
        size_t attempts = env_attempts;
        assert(helper_data(root, invocation, &returned, &result) && !result.tag);
        assert(returned.tag == (ok ? KOFUN_ENV_OK : KOFUN_ENV_ERR));
        assert((ok ? returned.ok.tag : returned.err.tag) == tag);
        if (some) {
            assert(returned.ok.some.data == owner);
            expect_text(&returned.ok.some, bytes, n);
        }
        assert(helper_readSize(root, invocation, &seen, &returned) && !returned.tag);
        assert(seen == (some ? (int64_t)n : ok ? 42 : 71));
        assert(env_attempts == attempts && env_live == live);
    }
}

static void check_leaf_calls(KofunRootAuthority *root, KofunRootIdentity invocation) {
    const size_t live = env_live;
    unsigned char bytes[255] = {0};
    bytes[254] = 255;
    KofunEnvironmentKey key = {0}, copy = {0};
    KofunInvalidEnvironmentKey invalid = {KOFUN_ENV_INVALID_KEY}, error = {0};
    assert(kofun_env_key_init(&key, bytes, sizeof bytes));
    assert(helper_key(root, invocation, &copy, &key));
    expect_key(&key, bytes, sizeof bytes);
    expect_key(&copy, bytes, sizeof bytes);
    assert(helper_invalid(root, invocation, &error, &invalid));
    assert(invalid.tag == KOFUN_ENV_INVALID_KEY && error.tag == invalid.tag);
    for (unsigned ok = 0; ok <= 1; ++ok) {
        KofunEnvironmentKeyResult input = {0}, output = {0};
        if (ok) assert(kofun_env_key_result_ok(&input, &copy));
        else assert(kofun_env_key_result_err(&input, &error));
        assert(helper_parsed(root, invocation, &output, &input));
        assert(input.tag == output.tag && output.tag == (ok ? KOFUN_ENV_OK : KOFUN_ENV_ERR));
        if (ok) expect_key(&output.ok, bytes, sizeof bytes);
        else assert(output.err.tag == KOFUN_ENV_INVALID_KEY);
        int64_t branch = -1;
        assert(helper_parseTag(root, invocation, &branch, &output));
        assert(!output.tag && branch == (ok ? 22 : 11));
    }
    const unsigned tags[] = {KOFUN_ENV_DUPLICATE_KEY, KOFUN_ENV_KEY_LIMIT, KOFUN_ENV_WOULD_WIDEN};
    for (size_t i = 0; i < sizeof tags / sizeof *tags; ++i) {
        size_t limit = i == 1 ? 256 : 0, actual = i == 1 ? 513 : 0;
        KofunEnvironmentAttenuationReason reason = {tags[i], limit, actual}, out = {0};
        assert(helper_why(root, invocation, &out, &reason));
        assert(reason.tag == tags[i] && out.tag == tags[i] && out.limit == limit && out.actual == actual);
        if (tags[i] != KOFUN_ENV_WOULD_WIDEN) {
            KofunEnvironmentGrantError grant = {tags[i], limit, actual}, returned = {0};
            assert(helper_grantError(root, invocation, &returned, &grant));
            assert(grant.tag == tags[i] && returned.tag == tags[i]);
            assert(returned.limit == limit && returned.actual == actual);
        }
    }
    check_list_calls(root, invocation);
    check_read_calls(root, invocation);
    assert(!kofun_failed && !env_fail_at && env_live == live);
}
