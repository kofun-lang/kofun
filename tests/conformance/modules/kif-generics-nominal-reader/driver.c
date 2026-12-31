#define _POSIX_C_SOURCE 200809L
#include "kif_nominal.h"
#include "file_publish.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Each argument arrives as one canonical TypeRef encoded in hexadecimal.
 * Only the test driver knows the answer file layout. */
static size_t unhex(uint8_t *bytes, size_t capacity, const char *text) {
    const char *digits = "0123456789abcdef";
    size_t n = strlen(text);
    assert(n % 2 == 0 && n / 2 <= capacity);
    for (size_t i = 0; i < n; i += 2) {
        const char *high = strchr(digits, text[i]), *low = strchr(digits, text[i + 1]);
        assert(high && low);
        bytes[i / 2] = (uint8_t)((high - digits) * 16 + (low - digits));
    }
    return n / 2;
}

static const char *status_name(KofunKifNominalStatus status) {
    static const char *const names[] = {
        "ok", "schema", "malformed", "digest", "provider", "noncanonical", "limit",
        "reference", "cycle", "visibility", "not-found", "argument", "memory"
    };
    assert((size_t)status < sizeof(names) / sizeof(*names));
    return names[status];
}

static void publish(const char *path, const KofunKifNominalAnswer *a) {
    uint8_t *bytes = malloc(192 + KOFUN_NOMINAL_REF_BYTES);
    assert(bytes && a->arity <= 2 && a->type_length <= KOFUN_NOMINAL_REF_BYTES);
    size_t n = 0;
    bytes[n++] = (uint8_t)a->visibility;
    memcpy(bytes + n, a->declaration_id, 32);
    n += 32;
    bytes[n++] = (uint8_t)a->arity;
    memcpy(bytes + n, a->binder_ids, 32 * a->arity);
    n += 32 * a->arity;
    memcpy(bytes + n, a->instance_id, 32);
    n += 32;
    bytes[n++] = (uint8_t)(a->member_ordinal >> 8);
    bytes[n++] = (uint8_t)a->member_ordinal;
    memcpy(bytes + n, a->type_id, 32);
    n += 32;
    memcpy(bytes + n, a->type_bytes, a->type_length);
    assert(kofun_kif_commit_envelope(path, bytes, n + a->type_length) == KOFUN_KIF_OK);
    free(bytes);
}

#include "../kif-generics-function-templates/driver.h"

int main(int argc, char **argv) {
    if (argc < 8) return 2;
    bool function = !strcmp(argv[6], "function");
    if (!function && (argc < 9 || argc > 12)) return 2;
    if (kofun_file_destination(argv[2]) || kofun_file_alias(argv[1], argv[2])) return 2;
    FILE *file = fopen(argv[1], "rb");
    assert(file && !fseek(file, 0, SEEK_END));
    long size = ftell(file);
    assert(size >= 0 && size <= KOFUN_KIF_MAX_ENVELOPE + 13);
    rewind(file);
    uint8_t *bytes = malloc((size_t)size + 1);
    assert(bytes && fread(bytes, 1, (size_t)size, file) == (size_t)size);
    assert(!fclose(file));

    if (function) {
        int status = functions(argc, argv, bytes, (size_t)size);
        free(bytes);
        return status;
    }
    KofunKifNominalQuery query = {0};
    assert(unhex(query.provider_package, 32, argv[3]) == 32);
    assert(unhex(query.provider_module, 32, argv[4]) == 32);
    assert(unhex(query.requesting_package, 32, argv[5]) == 32);
    query.shape = !strcmp(argv[6], "record") ? KOFUN_NOMINAL_RECORD :
                  !strcmp(argv[6], "adt") ? KOFUN_NOMINAL_ADT : 0;
    query.declaration = argv[7];
    query.member = argv[8];
    query.arity = (size_t)argc - 9;
    uint8_t *storage = malloc(2 * KOFUN_NOMINAL_REF_BYTES);
    assert(storage);
    for (size_t i = 0; i < query.arity && i < KOFUN_NOMINAL_ARITY; ++i) {
        uint8_t *arg = storage + i * KOFUN_NOMINAL_REF_BYTES;
        query.arguments[i].bytes = arg;
        query.arguments[i].length = unhex(arg, KOFUN_NOMINAL_REF_BYTES, argv[9 + i]);
    }
    KofunKifNominalAnswer *result = malloc(sizeof(*result)), *saved = malloc(sizeof(*saved));
    assert(result && saved);
    memset(result, 0x5a, sizeof(*result));
    memcpy(saved, result, sizeof(*saved));
    KofunKifNominalStatus status = kofun_kif_nominal_lookup(bytes, (size_t)size, &query, result);
    if (status == KOFUN_NOMINAL_OK) {
        memcpy(saved, result, sizeof(*saved));
        KofunKifNominalQuery wrong = query;
        wrong.arity = 0;
        assert(kofun_kif_nominal_lookup(bytes, (size_t)size, &wrong, result) == KOFUN_NOMINAL_ARGUMENT);
        assert(!memcmp(saved, result, sizeof(*result)));
        memset(result, 0, sizeof(*result));
        assert(kofun_kif_nominal_lookup(bytes, (size_t)size, &query, result) == KOFUN_NOMINAL_OK);
        assert(!memcmp(saved, result, sizeof(*result)));
        publish(argv[2], result);
    } else {
        assert(!memcmp(saved, result, sizeof(*result)));
    }
    puts(status_name(status));
    free(saved);
    free(result);
    free(storage);
    free(bytes);
    return status == KOFUN_NOMINAL_OK ? 0 : 1;
}
