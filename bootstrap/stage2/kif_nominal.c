/* Source-free lookup in the nominal subset of kofun.kif/generics-v3.
 * Index both ID-sorted sections before following any link. A successful
 * lookup cannot hide an invalid record in another declaration or view. */
#include "kif_nominal.h"
#include "../../unicode/kofun_unicode.h"

#include <stdlib.h>
#include <string.h>

enum {
    BINDER = 0x101, APPLICATION = 0x102, DECLARATION = 0x103,
    PRIMITIVE = 1, PARAMETER = 2, NOMINAL = 3, CONSTRUCTED = 4,
    DECLARATIONS = 64, CONSTRUCTORS = 64, INSTANCES = 8,
    ROW_BYTES = 1048576, RECORDS = 65536, LINKS = 262144
};

typedef KofunKifNominalStatus Status;
typedef KofunKifNominalRef Slice;

typedef struct {
    unsigned kind, view, required_view;
    const uint8_t *id;
    Slice body;
    size_t declaration;
} Record;

typedef struct {
    Record *record;
    unsigned arity, shape, count;
    const uint8_t *binders;
    Slice members;
    uint64_t dependencies;
    size_t instance_count;
    uint8_t instances[INSTANCES][32];
} Declaration;

typedef struct {
    Record *records;
    size_t count, public_count;
    Declaration declarations[DECLARATIONS];
    size_t declaration_count;
    Slice constructors[DECLARATIONS * CONSTRUCTORS];
    size_t constructor_count, row_bytes, links;
    uint8_t primitives[4][32];
    KofunKifNominalAnswer result;
} Module;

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

static Status envelope(Slice file, const KofunKifNominalQuery *query, Slice views[2]) {
    const uint8_t *header = take(&file, 12);
    if (!header || memcmp(header, "KIF\0", 4)) return KOFUN_NOMINAL_MALFORMED;
    if (be16(header + 4) != 3 || be16(header + 6) != 0) return KOFUN_NOMINAL_SCHEMA;
    if (file.length > KOFUN_KIF_MAX_ENVELOPE) return KOFUN_NOMINAL_LIMIT;
    if (be32(header + 8) != file.length) return KOFUN_NOMINAL_MALFORMED;
    Slice fields[9], payload = file;
    uint8_t digests[2][32];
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
    if (fields[3].length != 32 || fields[4].length != 32 ||
        memcmp(fields[3].bytes, query->provider_package, 32) ||
        memcmp(fields[4].bytes, query->provider_module, 32)) return KOFUN_NOMINAL_PROVIDER;
    for (size_t i = 0; i < 2; ++i) {
        if (fields[7 + i].length != 32 || memcmp(fields[7 + i].bytes, digests[i], 32))
            return KOFUN_NOMINAL_DIGEST;
        views[i] = fields[5 + i];
    }
    return KOFUN_NOMINAL_OK;
}

static Record *lookup(Module *m, const uint8_t *id) {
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
static bool charge_row(Module *m, const Record *r) {
    size_t cost = 73 + 2 * (6 + 32 + r->body.length);
    if (cost > ROW_BYTES - m->row_bytes) return false;
    m->row_bytes += cost;
    return true;
}

static Status index_record(Module *m, Record *r) {
    if (r->kind == DECLARATION) {
        if (m->declaration_count >= DECLARATIONS) return KOFUN_NOMINAL_LIMIT;
        r->declaration = m->declaration_count++;
        Declaration *d = &m->declarations[r->declaration];
        d->record = r;
        Slice body = r->body;
        const uint8_t *head = take(&body, 3);
        if (!head) return KOFUN_NOMINAL_MALFORMED;
        if (head[0] != r->view) return KOFUN_NOMINAL_VISIBILITY;
        d->arity = be16(head + 1);
        if (!d->arity || d->arity > KOFUN_NOMINAL_ARITY) return KOFUN_NOMINAL_LIMIT;
        d->binders = take(&body, 32 * d->arity);
        const uint8_t *shape = take(&body, 3);
        if (!d->binders || !shape || !body.length) return KOFUN_NOMINAL_MALFORMED;
        d->shape = shape[0];
        d->count = be16(shape + 1);
        if (d->shape == KOFUN_NOMINAL_RECORD) {
            if (!d->count || d->count > KOFUN_KIF_MAX_RECORD_FIELDS) return KOFUN_NOMINAL_LIMIT;
        } else if (d->shape == KOFUN_NOMINAL_ADT) {
            if (d->count < 2 || d->count > CONSTRUCTORS) return KOFUN_NOMINAL_LIMIT;
        } else return KOFUN_NOMINAL_SCHEMA;
        unsigned availability = r->view == KOFUN_KIF_VISIBILITY_PUBLIC ? 1 : 2;
        if (body.bytes[--body.length] != availability) return KOFUN_NOMINAL_VISIBILITY;
        d->members = body;
    } else if (r->kind == BINDER || r->kind == APPLICATION) {
        if (r->kind == BINDER && (r->body.length != 35 || r->body.bytes[32] != 1))
            return KOFUN_NOMINAL_REFERENCE;
        uint8_t expected[32];
        hash(r->kind == BINDER ? "kofun.id.type-parameter/v3" : "kofun.id.constructed-type/v3",
             r->body, expected);
        if (memcmp(expected, r->id, 32)) return KOFUN_NOMINAL_REFERENCE;
    } else return KOFUN_NOMINAL_SCHEMA;
    if (r->kind != APPLICATION && !charge_row(m, r)) return KOFUN_NOMINAL_LIMIT;
    return KOFUN_NOMINAL_OK;
}

static Status index_views(Module *m, Slice views[2]) {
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
            Status status = index_record(m, r);
            if (status) return status;
        }
        if (view.length) return KOFUN_NOMINAL_NONCANONICAL;
        if (!i) m->public_count = m->count;
    }
    return KOFUN_NOMINAL_OK;
}

/* A declaration supplies the binder scope. Substitution replaces a parameter
 * with a closed query argument, which has no access to provider binders.
 * Expand the single outer constructed ID into the same nominal encoding
 * used by the HIR. A nested reference is already in that encoding. */
typedef struct {
    Module *module;
    Declaration *owner;
    const KofunKifNominalQuery *query;
    unsigned view;
} Scope;

static bool append(Module *m, const uint8_t *data, size_t n) {
    KofunKifNominalAnswer *out = &m->result;
    if (n > sizeof(out->type_bytes) - out->type_length) return false;
    memcpy(out->type_bytes + out->type_length, data, n);
    out->type_length += n;
    return true;
}

static Status remember(Declaration *d, Slice bytes, uint8_t id[32]) {
    hash("kofun.id.constructed-type/v3", bytes, id);
    for (size_t i = 0; i < d->instance_count; ++i)
        if (!memcmp(d->instances[i], id, 32)) return KOFUN_NOMINAL_OK;
    if (d->instance_count == INSTANCES) return KOFUN_NOMINAL_LIMIT;
    memcpy(d->instances[d->instance_count++], id, 32);
    return KOFUN_NOMINAL_OK;
}

static Status type_ref(Scope scope, Slice *input, unsigned depth, bool *open);

static Status argument(Scope scope, Slice ref, unsigned depth) {
    bool open = false;
    if (!ref.bytes || !ref.length || ref.length > KOFUN_NOMINAL_REF_BYTES)
        return KOFUN_NOMINAL_ARGUMENT;
    scope.owner = NULL;
    Status status = type_ref(scope, &ref, depth, &open);
    if (status) return status;
    return ref.length || open ? KOFUN_NOMINAL_ARGUMENT : KOFUN_NOMINAL_OK;
}

static Status application(Scope scope, Slice *body, unsigned depth, bool *open) {
    if (depth >= KOFUN_NOMINAL_DEPTH) return KOFUN_NOMINAL_LIMIT;
    Module *m = scope.module;
    const uint8_t *head = take(body, 34);
    if (!head) return KOFUN_NOMINAL_MALFORMED;
    Record *target = lookup(m, head);
    if (!target || target->kind != DECLARATION) return KOFUN_NOMINAL_REFERENCE;
    Declaration *d = &m->declarations[target->declaration];
    if (target->view < scope.view) return KOFUN_NOMINAL_VISIBILITY;
    if (be16(head + 32) != d->arity) return KOFUN_NOMINAL_REFERENCE;
    if (!scope.query)
        scope.owner->dependencies |= UINT64_C(1) << target->declaration;
    const uint8_t tag = NOMINAL;
    if (!append(m, &tag, 1)) return KOFUN_NOMINAL_LIMIT;
    size_t start = m->result.type_length;
    if (!append(m, head, 34)) return KOFUN_NOMINAL_LIMIT;
    bool parameterized = false;
    for (unsigned i = 0; i < d->arity; ++i) {
        Status status = type_ref(scope, body, depth + 1, &parameterized);
        if (status) return status;
    }
    if (parameterized) {
        *open = true;
        return KOFUN_NOMINAL_OK;
    }
    /* An open parent may still have a closed child that counts once. */
    uint8_t id[32];
    Slice encoded = {m->result.type_bytes + start, m->result.type_length - start};
    return remember(d, encoded, id);
}

static Status type_ref(Scope scope, Slice *input, unsigned depth, bool *open) {
    Module *m = scope.module;
    if (++m->links > LINKS) return KOFUN_NOMINAL_LIMIT;
    const uint8_t *tag = take(input, 1);
    if (!tag) return KOFUN_NOMINAL_MALFORMED;
    if (*tag == NOMINAL) return application(scope, input, depth, open);
    const uint8_t *id = take(input, 32);
    if (!id) return KOFUN_NOMINAL_MALFORMED;
    if (*tag == PRIMITIVE) {
        for (size_t i = 0; i < 4; ++i)
            if (!memcmp(m->primitives[i], id, 32))
                return append(m, tag, 33) ? KOFUN_NOMINAL_OK : KOFUN_NOMINAL_LIMIT;
        return scope.owner ? KOFUN_NOMINAL_REFERENCE : KOFUN_NOMINAL_ARGUMENT;
    }
    if (!scope.owner) return KOFUN_NOMINAL_ARGUMENT;
    if (*tag != PARAMETER) return KOFUN_NOMINAL_SCHEMA;
    for (size_t i = 0; i < scope.owner->arity; ++i) {
        if (memcmp(id, scope.owner->binders + 32 * i, 32)) continue;
        if (scope.query) return argument(scope, scope.query->arguments[i], depth);
        *open = true;
        return append(m, tag, 33) ? KOFUN_NOMINAL_OK : KOFUN_NOMINAL_LIMIT;
    }
    return KOFUN_NOMINAL_REFERENCE;
}

static Status member_type(Scope scope, Slice type) {
    Module *m = scope.module;
    bool open = false;
    m->result.type_length = 0;
    if (!type.length) return KOFUN_NOMINAL_OK;
    if (*type.bytes == CONSTRUCTED) {
        Record *r = lookup(m, type.bytes + 1);
        if (!r || r->kind != APPLICATION) return KOFUN_NOMINAL_REFERENCE;
        if (r->view < scope.view) return KOFUN_NOMINAL_VISIBILITY;
        if (!scope.query) {
            if (!charge_row(m, r) || ++m->links > LINKS) return KOFUN_NOMINAL_LIMIT;
            if (r->required_view < scope.view) r->required_view = scope.view;
        }
        Slice body = r->body;
        Status status = application(scope, &body, 0, &open);
        if (status) return status;
        if (body.length) return KOFUN_NOMINAL_NONCANONICAL;
    } else {
        if (*type.bytes == NOMINAL) return KOFUN_NOMINAL_NONCANONICAL;
        Status status = type_ref(scope, &type, 0, &open);
        if (status) return status;
    }
    return open && scope.query ? KOFUN_NOMINAL_ARGUMENT : KOFUN_NOMINAL_OK;
}

static bool identifier(Slice name) {
    static const char *const keywords[] = {
        "fn", "let", "mut", "return", "if", "else", "while", "for", "in",
        "break", "continue", "true", "false", "match", "type", "par"
    };
    if (!name.length || name.length > UINT16_MAX ||
        !kofun_unicode_identifier_is_canonical(name.bytes, name.length)) return false;
    for (size_t i = 0; i < sizeof(keywords) / sizeof(*keywords); ++i)
        if (text_is(name, keywords[i])) return false;
    return true;
}

static Status next_member(const Declaration *d, Slice *members, Slice *name, Slice *type) {
    const uint8_t *length = take(members, 2);
    if (!length) return KOFUN_NOMINAL_MALFORMED;
    name->length = be16(length);
    name->bytes = take(members, name->length);
    if (!name->bytes) return KOFUN_NOMINAL_MALFORMED;
    if (!identifier(*name)) return KOFUN_NOMINAL_NONCANONICAL;
    if (d->shape == KOFUN_NOMINAL_ADT) {
        if (text_is(*name, "_")) return KOFUN_NOMINAL_NONCANONICAL;
        const uint8_t *count = take(members, 2);
        if (!count) return KOFUN_NOMINAL_MALFORMED;
        if (be16(count) > 1) return KOFUN_NOMINAL_LIMIT;
        if (!be16(count)) {
            *type = (Slice){0};
            return KOFUN_NOMINAL_OK;
        }
    }
    const uint8_t *value = take(members, 1);
    if (!value) return KOFUN_NOMINAL_MALFORMED;
    if (*value != 1) return KOFUN_NOMINAL_SCHEMA;
    *type = (Slice){take(members, 33), 33};
    return type->bytes ? KOFUN_NOMINAL_OK : KOFUN_NOMINAL_MALFORMED;
}

static int compare_names(const void *a, const void *b) {
    const Slice *x = a, *y = b;
    if (x->length != y->length) return x->length < y->length ? -1 : 1;
    return memcmp(x->bytes, y->bytes, x->length);
}

static bool unique(Slice *names, size_t count) {
    qsort(names, count, sizeof(*names), compare_names);
    for (size_t i = 1; i < count; ++i)
        if (same(names[i - 1], names[i])) return false;
    return true;
}

static Status validate_declaration(Module *m, Declaration *d) {
    unsigned view = d->record->view;
    for (unsigned i = 0; i < d->arity; ++i) {
        Record *binder = lookup(m, d->binders + 32 * i);
        if (!binder || binder->kind != BINDER || binder->required_view ||
            memcmp(binder->body.bytes, d->record->id, 32) || be16(binder->body.bytes + 33) != i)
            return KOFUN_NOMINAL_REFERENCE;
        if (binder->view != view) return KOFUN_NOMINAL_VISIBILITY;
        binder->required_view = view;
        m->links += 2;
    }
    Slice fields[KOFUN_KIF_MAX_RECORD_FIELDS];
    Slice members = d->members;
    Scope scope = {m, d, NULL, view};
    for (size_t i = 0; i < d->count; ++i) {
        Slice name, type;
        Status status = next_member(d, &members, &name, &type);
        if (status) return status;
        if (d->shape == KOFUN_NOMINAL_ADT) m->constructors[m->constructor_count++] = name;
        else fields[i] = name;
        status = member_type(scope, type);
        if (status) return status;
    }
    if (members.length || (d->shape == KOFUN_NOMINAL_RECORD && !unique(fields, d->count)))
        return KOFUN_NOMINAL_NONCANONICAL;
    return KOFUN_NOMINAL_OK;
}

/* A declaration stores its SymbolId, without the source spelling.
 * The reserved type names are finite, so both kinds can be ruled out
 * even for declarations unrelated to the requested member. */
static Status validate_names(Module *m, const uint8_t module[32]) {
    static const char *const reserved[] = {
        "Int", "Bool", "Float", "Unit", "Text", "List", "Bytes", "Fixed", "DecimalError",
        "_", "RootAuthority", "EnvironmentAuthority", "EnvironmentKey"
    };
    for (size_t i = 0; i < sizeof(reserved) / sizeof(*reserved); ++i) {
        for (unsigned shape = 1; shape <= 2; ++shape) {
            uint8_t id[32];
            kofun_kif_type_symbol_id(module, shape == KOFUN_NOMINAL_ADT, reserved[i],
                                     (uint16_t)strlen(reserved[i]), id);
            if (lookup(m, id)) return KOFUN_NOMINAL_NONCANONICAL;
        }
    }
    return KOFUN_NOMINAL_OK;
}

static Status validate_graph(Module *m) {
    static const char *const primitives[] = {"Int", "Bool", "Text", "Unit"};
    for (size_t i = 0; i < 4; ++i) {
        Slice name = {(const uint8_t *)primitives[i], strlen(primitives[i])};
        hash("kofun.id.primitive/v1", name, m->primitives[i]);
    }
    for (size_t i = 0; i < m->declaration_count; ++i) {
        Status status = validate_declaration(m, &m->declarations[i]);
        if (status) return status;
    }
    if (!unique(m->constructors, m->constructor_count)) return KOFUN_NOMINAL_NONCANONICAL;
    for (size_t i = 0; i < m->count; ++i) {
        Record *r = &m->records[i];
        if (r->kind != DECLARATION && r->view != r->required_view)
            return KOFUN_NOMINAL_NONCANONICAL;
    }
    /* At most 64 declarations. Close all by-value paths, including
     * references below another application's arguments, without recursion. */
    for (size_t k = 0; k < m->declaration_count; ++k) {
        for (size_t i = 0; i < m->declaration_count; ++i) {
            if (m->declarations[i].dependencies & (UINT64_C(1) << k))
                m->declarations[i].dependencies |= m->declarations[k].dependencies;
        }
        if (m->declarations[k].dependencies & (UINT64_C(1) << k)) return KOFUN_NOMINAL_CYCLE;
    }
    return KOFUN_NOMINAL_OK;
}

static Status resolve(Module *m, const KofunKifNominalQuery *query) {
    Slice name = {(const uint8_t *)query->declaration, strlen(query->declaration)};
    Slice member = {(const uint8_t *)query->member, strlen(query->member)};
    if (!identifier(name) || !identifier(member) ||
        (query->shape != KOFUN_NOMINAL_RECORD && query->shape != KOFUN_NOMINAL_ADT))
        return KOFUN_NOMINAL_ARGUMENT;
    uint8_t id[32];
    kofun_kif_type_symbol_id(query->provider_module, query->shape == KOFUN_NOMINAL_ADT,
                             query->declaration, (uint16_t)name.length, id);
    Record *r = lookup(m, id);
    if (!r || r->kind != DECLARATION) return KOFUN_NOMINAL_NOT_FOUND;
    unsigned view = memcmp(query->requesting_package, query->provider_package, 32)
        ? KOFUN_KIF_VISIBILITY_PUBLIC : KOFUN_KIF_VISIBILITY_INTERNAL;
    if (r->view < view) return KOFUN_NOMINAL_VISIBILITY;
    Declaration *d = &m->declarations[r->declaration];
    if (d->shape != query->shape) return KOFUN_NOMINAL_REFERENCE;
    uint8_t other[32];
    kofun_kif_type_symbol_id(query->provider_module, query->shape != KOFUN_NOMINAL_ADT,
                             query->declaration, (uint16_t)name.length, other);
    if (lookup(m, other)) return KOFUN_NOMINAL_NONCANONICAL;
    if (query->arity != d->arity) return KOFUN_NOMINAL_ARGUMENT;

    /* Provider and consumer are separate instantiation contexts. An
     * internal-only addition to a valid interface cannot exhaust a
     * consumer's budget for the same public declaration. */
    m->links = 0;
    for (size_t i = 0; i < m->declaration_count; ++i) m->declarations[i].instance_count = 0;
    Scope scope = {m, d, query, view};
    KofunKifNominalAnswer *out = &m->result;
    memset(out, 0, sizeof(*out));
    out->visibility = (KofunKifVisibility)r->view;
    out->arity = d->arity;
    memcpy(out->declaration_id, id, 32);
    memcpy(out->binder_ids, d->binders, 32 * d->arity);
    uint8_t count[2] = {0, (uint8_t)d->arity};
    if (!append(m, id, 32) || !append(m, count, 2)) return KOFUN_NOMINAL_LIMIT;
    for (size_t i = 0; i < d->arity; ++i) {
        Status status = argument(scope, query->arguments[i], 1);
        if (status) return status;
    }
    Slice instance = {out->type_bytes, out->type_length};
    Status status = remember(d, instance, out->instance_id);
    if (status) return status;
    /* All members of this concrete receiver must fit the same bounds,
     * including those after the requested member. */
    Slice members = d->members, selected = {0};
    bool found = false;
    for (size_t i = 0; i < d->count; ++i) {
        Slice key, type;
        status = next_member(d, &members, &key, &type);
        if (status) return status;
        if (same(key, member)) {
            found = true;
            out->member_ordinal = i;
            selected = type;
        } else {
            status = member_type(scope, type);
            if (status) return status;
        }
    }
    if (!found) return KOFUN_NOMINAL_NOT_FOUND;
    memset(out->type_bytes, 0, sizeof(out->type_bytes));
    status = member_type(scope, selected);
    if (status) return status;
    if (out->type_length) {
        Slice payload = {out->type_bytes + 1, out->type_length - 1};
        if (out->type_bytes[0] == PRIMITIVE) memcpy(out->type_id, payload.bytes, 32);
        else hash("kofun.id.constructed-type/v3", payload, out->type_id);
    }
    return KOFUN_NOMINAL_OK;
}

KofunKifNominalStatus kofun_kif_nominal_lookup(
    const uint8_t *bytes, size_t length,
    const KofunKifNominalQuery *query, KofunKifNominalAnswer *answer
) {
    if (!bytes || !query || !answer || !query->declaration || !query->member ||
        zero_id(query->provider_package) || zero_id(query->provider_module) ||
        zero_id(query->requesting_package)) return KOFUN_NOMINAL_ARGUMENT;
    Slice views[2];
    Status status = envelope((Slice){bytes, length}, query, views);
    if (status) return status;
    Module *m = calloc(1, sizeof(*m));
    if (!m) return KOFUN_NOMINAL_MEMORY;
    status = index_views(m, views);
    if (!status) status = validate_names(m, query->provider_module);
    if (!status) status = validate_graph(m);
    if (!status) status = resolve(m, query);
    if (!status) *answer = m->result;
    free(m->records);
    free(m);
    return status;
}
