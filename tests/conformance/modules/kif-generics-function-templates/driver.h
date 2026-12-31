/* The command-line transport belongs to the integration test. The
 * production entry point takes only the interface and trusted call facts. */
#include "kif_function.h"

static void put_u16(uint8_t *bytes, size_t *offset, unsigned n) {
    assert(n <= UINT16_MAX);
    bytes[(*offset)++] = (uint8_t)(n >> 8);
    bytes[(*offset)++] = (uint8_t)n;
}

static void publish_calls(const char *path, const KofunKifFunctionAnswer *results, size_t count) {
    uint8_t *bytes = malloc(count * 544);
    assert(bytes);
    size_t n = 0;
    for (size_t i = 0; i < count; ++i) {
        const KofunKifFunctionAnswer *a = &results[i];
        assert(a->arity && a->arity <= KOFUN_FUNCTION_ARITY);
        assert(a->count && a->count <= KOFUN_FUNCTION_VALUES && a->result_slot < a->count);
        bytes[n++] = (uint8_t)a->visibility;
        memcpy(bytes + n, a->declaration_id, 32);
        n += 32;
        memcpy(bytes + n, a->template_id, 32);
        n += 32;
        memcpy(bytes + n, a->body_digest, 32);
        n += 32;
        bytes[n++] = (uint8_t)a->arity;
        memcpy(bytes + n, a->binder_ids, 32 * a->arity);
        n += 32 * a->arity;
        memcpy(bytes + n, a->instance_id, 32);
        n += 32;
        bytes[n++] = (uint8_t)a->count;
        bytes[n++] = (uint8_t)a->result_slot;
        memcpy(bytes + n, a->modes, a->count);
        n += a->count;
        memcpy(bytes + n, a->parameters, 33 * a->count);
        n += 33 * a->count;
        memcpy(bytes + n, a->result, 33);
        n += 33;
        put_u16(bytes, &n, a->layout_inputs);
        put_u16(bytes, &n, a->cleanup_inputs);
        put_u16(bytes, &n, a->text);
        put_u16(bytes, &n, a->taken);
        put_u16(bytes, &n, a->cleanup);
    }
    assert(kofun_kif_commit_envelope(path, bytes, n) == KOFUN_KIF_OK);
    free(bytes);
}

/* One argument per call. Length-prefixed TypeRefs also exercise malformed
 * slices without giving the reader access to any spelling of a type. */
static int functions(int argc, char **argv, const uint8_t *bytes, size_t length) {
    KofunKifFunctionQuery q = {0};
    assert(unhex(q.provider_package, 32, argv[3]) == 32);
    assert(unhex(q.provider_module, 32, argv[4]) == 32);
    assert(unhex(q.requesting_package, 32, argv[5]) == 32);
    q.declaration = argv[7];
    q.call_count = (size_t)argc - 8;
    size_t slots = q.call_count + 1, size = slots * sizeof(KofunKifFunctionAnswer);
    assert(q.call_count <= KOFUN_FUNCTION_CALLS + 1);
    KofunKifFunctionCall *calls = calloc(slots, sizeof(*calls));
    uint8_t *inputs = malloc(slots * 1024);
    KofunKifFunctionAnswer *results = malloc(size), *saved = malloc(size);
    assert(calls && inputs && results && saved);
    q.calls = calls;
    for (size_t i = 0; i < q.call_count; ++i) {
        KofunKifFunctionCall *c = &calls[i];
        uint8_t *p = inputs + i * 1024;
        size_t n = unhex(p, 1024, argv[8 + i]);
        assert(n >= 4);
        c->arity = p[0];
        c->count = p[1];
        c->borrowed = p[2] * 256u + p[3];
        size_t pos = 4;
        for (size_t j = 0; j < c->arity + c->count; ++j) {
            assert(pos < n);
            size_t len = p[pos++];
            assert(len <= n - pos);
            KofunKifNominalRef ref = {p + pos, len};
            if (j < c->arity) {
                if (j < KOFUN_FUNCTION_ARITY) c->types[j] = ref;
            } else if (j - c->arity < KOFUN_FUNCTION_VALUES) c->values[j - c->arity] = ref;
            pos += len;
        }
        assert(pos == n);
    }
    memset(results, 0x5a, size);
    memcpy(saved, results, size);
    KofunKifNominalStatus status = kofun_kif_function_lookup(bytes, length, &q, results, q.call_count);
    if (status == KOFUN_NOMINAL_OK) {
        assert(q.call_count > 0);
        assert(!memcmp(saved + q.call_count, results + q.call_count, sizeof(*saved)));
        memcpy(saved, results, size);
        assert(kofun_kif_function_lookup(bytes, length, &q, results, q.call_count - 1) == KOFUN_NOMINAL_ARGUMENT);
        assert(!memcmp(saved, results, size));
        size_t arity = calls[q.call_count - 1].arity;
        calls[q.call_count - 1].arity = 0;
        assert(kofun_kif_function_lookup(bytes, length, &q, results, slots) == KOFUN_NOMINAL_ARGUMENT);
        assert(!memcmp(saved, results, size));
        calls[q.call_count - 1].arity = arity;
        memset(results, 0, (slots - 1) * sizeof(*results));
        assert(kofun_kif_function_lookup(bytes, length, &q, results, slots) == KOFUN_NOMINAL_OK);
        assert(!memcmp(saved, results, size));
        publish_calls(argv[2], results, q.call_count);
    } else assert(!memcmp(saved, results, size));
    puts(status_name(status));
    free(saved);
    free(results);
    free(inputs);
    free(calls);
    return status == KOFUN_NOMINAL_OK ? 0 : 1;
}
