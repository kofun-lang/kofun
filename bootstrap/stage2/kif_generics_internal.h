/* Common framing and bounded, two-view index for the source-free v3
 * readers. Each profile validates every row, even in the hidden section,
 * before resolving a query. The index borrows slices from the input. */
#ifndef KOFUN_KIF_GENERICS_INTERNAL_H
#define KOFUN_KIF_GENERICS_INTERNAL_H

#include "kif_nominal.h"
#include "../../unicode/kofun_unicode.h"

#include <stdlib.h>
#include <string.h>

enum {
    BINDER = 0x101, APPLICATION = 0x102, DECLARATION = 0x103, FUNCTION = 0x104, BODY = 0x109,
    PRIMITIVE = 1, PARAMETER = 2, DECLARATIONS = 64, CONSTRUCTORS = 64, FUNCTIONS = 128,
    INSTANCES = 8, ROW_BYTES = 1048576, RECORDS = 65536
};

typedef KofunKifNominalStatus Status;
typedef KofunKifNominalRef Slice;

typedef struct {
    unsigned kind, view, required_view;
    const uint8_t *id;
    Slice body;
    union {
        size_t declaration;    /* Nominal declaration table index. */
        size_t body_plus_one;  /* One-based template record index, or zero if absent. */
    };
} Record;

typedef struct {
    Record *records;
    size_t count, public_count, row_bytes;
    uint8_t primitives[4][32];
} Index;

typedef struct {
    Record *decl, *template_record;
    const uint8_t *binders, *parameters, *result, *modes, *digest;
    unsigned arity, count, slot, layout, cleanup;
} Function;

typedef struct {
    Record *record;
    unsigned arity, shape, count;
    const uint8_t *binders;
    Slice members;
    uint64_t dependencies;
    size_t instance_count;
    uint8_t instances[INSTANCES][32];
} KifGenericDeclaration;

typedef struct {
    Index index;
    KofunKifVisibility view;
    uint8_t module_id[32], digest[32];
    Function functions[FUNCTIONS];
    size_t function_count;
    KifGenericDeclaration declarations[DECLARATIONS];
    size_t declaration_count;
    Slice constructors[DECLARATIONS * CONSTRUCTORS];
    size_t constructor_count, links;
    KofunKifNominalAnswer result;
} KifGenericModule;

/* The two public lookups share one index and one validation pass. A checked
 * function borrows the same record slices as a checked nominal declaration. */
Status kofun_kif_validate_module(KifGenericModule *m, Slice views[2], const uint8_t module[32]);
Status kofun_kif_validate_functions(KifGenericModule *m, const uint8_t module[32]);

static const uint8_t *take(Slice *s, size_t n) {
    if (n > s->length) return NULL;
    const uint8_t *p = s->bytes;
    s->bytes += n;
    s->length -= n;
    return p;
}

static unsigned be16(const uint8_t *p) {
    return ((unsigned)p[0] << 8) | p[1];
}

static uint32_t be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | be16(p + 2);
}

static bool same(Slice x, Slice y) {
    return x.length == y.length && !memcmp(x.bytes, y.bytes, x.length);
}

static bool text_is(Slice x, const char *s) {
    return same(x, (Slice){(const uint8_t *)s, strlen(s)});
}

static bool zero_id(const uint8_t *id) {
    static const uint8_t zero[32] = {0};
    return !memcmp(id, zero, sizeof(zero));
}

static void hash(const char *domain, Slice data, uint8_t id[32]) {
    kofun_kif_framed_hash(domain, data.bytes, (uint32_t)data.length, id);
}

/* Report only which expected binding failed, never identity bytes from
 * an unverified envelope. The standalone readers retain one status. */
typedef struct {
    bool package, module;
} KifProviderMismatch;

static Status envelope(Slice file, const uint8_t package[32],
                       const uint8_t module[32], Slice views[2], uint8_t digests[2][32],
                       KifProviderMismatch *mismatch) {
    const uint8_t *header = take(&file, 12);
    if (!header || memcmp(header, "KIF\0", 4)) return KOFUN_NOMINAL_MALFORMED;
    if (be16(header + 4) != 3 || be16(header + 6) != 0) return KOFUN_NOMINAL_SCHEMA;
    if (file.length > KOFUN_KIF_MAX_ENVELOPE) return KOFUN_NOMINAL_LIMIT;
    if (be32(header + 8) != file.length) return KOFUN_NOMINAL_MALFORMED;
    Slice fields[9], payload = file;
    for (size_t i = 0; i < 9; ++i) {
        const uint8_t *field = take(&file, 6);
        if (!field) return KOFUN_NOMINAL_MALFORMED;
        if (be16(field) != 0x8001 + i) return KOFUN_NOMINAL_NONCANONICAL;
        size_t n = be32(field + 2);
        fields[i] = (Slice){take(&file, n), n};
        if (!fields[i].bytes) return KOFUN_NOMINAL_MALFORMED;
        /* The package digest includes the entire public prefix. */
        if (i == 5 || i == 6) {
            Slice prefix = {payload.bytes, payload.length - file.length};
            hash(i == 5 ? "kofun.digest.public-semantic/v3" : "kofun.digest.package-internal/v3",
                 prefix, digests[i - 5]);
        }
    }
    if (file.length) return KOFUN_NOMINAL_NONCANONICAL;
    if (!text_is(fields[0], "kofun.kif/generics-v3") || !text_is(fields[1], "kofun-2026") ||
        !text_is(fields[2], "semantic-compatibility-3")) return KOFUN_NOMINAL_SCHEMA;
    KifProviderMismatch wrong = {
        fields[3].length != 32 || memcmp(fields[3].bytes, package, 32),
        fields[4].length != 32 || memcmp(fields[4].bytes, module, 32)
    };
    if (wrong.package || wrong.module) {
        if (mismatch) *mismatch = wrong;
        return KOFUN_NOMINAL_PROVIDER;
    }
    for (size_t i = 0; i < 2; ++i) {
        if (fields[7 + i].length != 32 || memcmp(fields[7 + i].bytes, digests[i], 32))
            return KOFUN_NOMINAL_DIGEST;
        views[i] = fields[5 + i];
    }
    return KOFUN_NOMINAL_OK;
}

/* One resolution request may need several members and one function. All
 * of them must see the same checked module and the same caller view. */
static inline void kif_generic_close(KifGenericModule *m) {
    free(m->index.records);
    free(m);
}

static inline Status kif_generic_open(Slice file, const uint8_t package[32],
        const uint8_t module[32], const uint8_t caller[32], KifGenericModule **out,
        KifProviderMismatch *mismatch) {
    Slice views[2];
    uint8_t digests[2][32];
    Status status = envelope(file, package, module, views, digests, mismatch);
    if (status) return status;
    KifGenericModule *m = calloc(1, sizeof(*m));
    if (!m) return KOFUN_NOMINAL_MEMORY;
    status = kofun_kif_validate_module(m, views, module);
    if (status) {
        kif_generic_close(m);
        return status;
    }
    memcpy(m->module_id, module, 32);
    bool local = memcmp(package, caller, 32) == 0;
    m->view = local ? KOFUN_KIF_VISIBILITY_INTERNAL : KOFUN_KIF_VISIBILITY_PUBLIC;
    memcpy(m->digest, digests[local ? 1 : 0], 32);
    *out = m;
    return KOFUN_NOMINAL_OK;
}

static Record *lookup(Index *m, const uint8_t *id) {
    for (unsigned view = 0; view < 2; ++view) {
        size_t low = view ? m->public_count : 0;
        size_t high = view ? m->count : m->public_count;
        while (low < high) {
            size_t mid = low + (high - low) / 2;
            int cmp = memcmp(id, m->records[mid].id, 32);
            if (!cmp) return &m->records[mid];
            if (cmp < 0) high = mid;
            else low = mid + 1;
        }
    }
    return NULL;
}

/* Charge the producer's private row size, including each use of a shared
 * application before deduplication. Each row has 73 bytes of key/framing
 * plus the hex encoding of its record header, ID and body. */
static inline bool charge_row(Index *m, const Record *r) {
    size_t cost = 73 + 2 * (6 + 32 + r->body.length);
    if (cost > ROW_BYTES - m->row_bytes) return false;
    m->row_bytes += cost;
    return true;
}

static const char *const kif_primitive_names[] = {"Int", "Bool", "Text", "Unit"};

static void kif_primitive_id(size_t index, uint8_t id[32]) {
    const char *name = kif_primitive_names[index];
    hash("kofun.id.primitive/v1", (Slice){(const uint8_t *)name, strlen(name)}, id);
}

static inline Status index_views(Index *m, Slice views[2]) {
    for (size_t i = 0; i < 4; ++i) kif_primitive_id(i, m->primitives[i]);
    size_t count[2];
    for (unsigned i = 0; i < 2; ++i) {
        const uint8_t *p = take(&views[i], 4);
        if (!p) return KOFUN_NOMINAL_MALFORMED;
        count[i] = be32(p);
        if (count[i] > RECORDS) return KOFUN_NOMINAL_LIMIT;
        if (count[i] > views[i].length / 38) return KOFUN_NOMINAL_MALFORMED;
    }
    if (count[0] + count[1] > RECORDS) return KOFUN_NOMINAL_LIMIT;
    if (count[0] + count[1]) {
        m->records = calloc(count[0] + count[1], sizeof(*m->records));
        if (!m->records) return KOFUN_NOMINAL_MEMORY;
    }
    for (unsigned i = 0; i < 2; ++i) {
        Slice view = views[i];
        const uint8_t *last = NULL;
        for (size_t j = 0; j < count[i]; ++j) {
            const uint8_t *header = take(&view, 6);
            if (!header) return KOFUN_NOMINAL_MALFORMED;
            size_t length = be32(header + 2);
            const uint8_t *id = take(&view, length);
            if (!id || length < 32 || zero_id(id)) return KOFUN_NOMINAL_MALFORMED;
            if ((last && memcmp(last, id, 32) >= 0) || (i && lookup(m, id)))
                return KOFUN_NOMINAL_NONCANONICAL;
            last = id;
            Record *r = &m->records[m->count++];
            r->kind = be16(header);
            r->view = i ? KOFUN_KIF_VISIBILITY_INTERNAL : KOFUN_KIF_VISIBILITY_PUBLIC;
            r->id = id;
            r->body = (Slice){id + 32, length - 32};
            if (r->kind == BINDER) {
                if (r->body.length != 35 || r->body.bytes[32] != 1)
                    return KOFUN_NOMINAL_REFERENCE;
                uint8_t expected[32];
                hash("kofun.id.type-parameter/v3", r->body, expected);
                if (memcmp(expected, r->id, 32)) return KOFUN_NOMINAL_REFERENCE;
            }
        }
        if (view.length) return KOFUN_NOMINAL_NONCANONICAL;
        if (!i) m->public_count = m->count;
    }
    return KOFUN_NOMINAL_OK;
}

/* The lexer distinguishes this finite set from identifiers. Name
 * spellings are absent on the wire, so derive their IDs in both readers. */
static const char *const keywords[] = {
    "fn", "let", "mut", "return", "if", "else", "while", "for", "in",
    "break", "continue", "true", "false", "match", "type", "par"
};

static bool identifier(Slice name) {
    if (!name.length || name.length > UINT16_MAX ||
        !kofun_unicode_identifier_is_canonical(name.bytes, name.length)) return false;
    for (size_t i = 0; i < sizeof(keywords) / sizeof(*keywords); ++i)
        if (text_is(name, keywords[i])) return false;
    return true;
}

static Status bind_scope(Index *m, const Record *owner, const uint8_t *binders, size_t arity) {
    unsigned view = owner->view;
    for (unsigned i = 0; i < arity; ++i) {
        Record *binder = lookup(m, binders + 32 * i);
        if (!binder || binder->kind != BINDER || binder->required_view ||
            memcmp(binder->body.bytes, owner->id, 32) || be16(binder->body.bytes + 33) != i)
            return KOFUN_NOMINAL_REFERENCE;
        if (binder->view != view) return KOFUN_NOMINAL_VISIBILITY;
        binder->required_view = view;
    }
    return KOFUN_NOMINAL_OK;
}

#endif
