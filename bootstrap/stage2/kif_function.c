/* Source-free direct returns in kofun.kif/generics-v3. Match the typed
 * body to its open signature before any caller can equate two binders. */
#include "kif_function.h"
#include "kif_generics_internal.h"

enum {
    PLAIN = 1, READ = 2, TAKE = 3, BINDERS = 256, PARAMETERS = 512,
    REF = 33, CORE = 5 + REF, FUNCTION_NAME_BYTES = 127
};

static int primitive(const Index *index, const uint8_t *type) {
    if (type[0] == PRIMITIVE) {
        for (int i = 0; i < 3; ++i)
            if (!memcmp(index->primitives[i], type + 1, 32)) return i;
    }
    return -1;
}

static int ordinal(const Function *f, const uint8_t *type) {
    if (type[0] == PARAMETER) {
        for (unsigned i = 0; i < f->arity; ++i)
            if (!memcmp(f->binders + i * 32, type + 1, 32)) return (int)i;
    }
    return -1;
}

static Status signature(Index *index, Function *f) {
    Slice s = f->decl->body;
    const uint8_t *head = take(&s, 3);
    if (!head) return KOFUN_NOMINAL_MALFORMED;
    if (head[0] != f->decl->view) return KOFUN_NOMINAL_VISIBILITY;
    f->arity = be16(head + 1);
    if (!f->arity || f->arity > KOFUN_FUNCTION_ARITY) return KOFUN_NOMINAL_LIMIT;
    f->binders = take(&s, 32 * f->arity);
    const uint8_t *count = take(&s, 2);
    if (!f->binders || !count) return KOFUN_NOMINAL_MALFORMED;
    Status status = bind_scope(index, f->decl, f->binders, f->arity);
    if (status) return status;
    f->count = be16(count);
    if (!f->count || f->count > KOFUN_FUNCTION_VALUES) return KOFUN_NOMINAL_LIMIT;
    f->parameters = take(&s, REF * f->count);
    f->result = take(&s, REF);
    const uint8_t *modes = take(&s, 2);
    if (!f->parameters || !f->result || !modes) return KOFUN_NOMINAL_MALFORMED;
    if (be16(modes) != f->count) return KOFUN_NOMINAL_NONCANONICAL;
    f->modes = take(&s, f->count);
    const uint8_t *tail = take(&s, 5);
    if (!f->modes || !tail || s.length) return KOFUN_NOMINAL_MALFORMED;
    if (be16(tail) || be16(tail + 2)) return KOFUN_NOMINAL_SCHEMA;
    if (tail[4] != (f->decl->view == KOFUN_KIF_VISIBILITY_PUBLIC ? 1 : 2))
        return KOFUN_NOMINAL_VISIBILITY;
    unsigned used = 0;
    for (unsigned i = 0; i < f->count; ++i) {
        const uint8_t *type = f->parameters + REF * i;
        if (f->modes[i] < PLAIN || f->modes[i] > TAKE) return KOFUN_NOMINAL_SCHEMA;
        int binder = ordinal(f, type);
        if (binder >= 0) {
            used |= 1u << binder;
            f->layout |= 1u << i;
            f->cleanup |= 1u << i;
        } else {
            int kind = primitive(index, type);
            if (kind < 0) return KOFUN_NOMINAL_REFERENCE;
            if (kind == 2) f->cleanup |= 1u << i;
        }
    }
    if (used != (1u << f->arity) - 1) return KOFUN_NOMINAL_REFERENCE;
    return KOFUN_NOMINAL_OK;
}

static Status validate_body(Function *f) {
    Slice s = f->template_record->body;
    /* The owner is the link already checked while indexing bodies. */
    const uint8_t *head = take(&s, 36);
    if (!head) return KOFUN_NOMINAL_MALFORMED;
    if (be32(head + 32) != CORE) return KOFUN_NOMINAL_SCHEMA;
    const uint8_t *core = take(&s, CORE);
    const uint8_t *map = take(&s, 2);
    if (!core || !map) return KOFUN_NOMINAL_MALFORMED;
    if (core[0] != 1 || core[1] != 1) return KOFUN_NOMINAL_SCHEMA;
    f->slot = be16(core + 2);
    if (f->slot >= f->count || core[4] != f->modes[f->slot] ||
        memcmp(core + 5, f->result, REF) ||
        memcmp(f->parameters + REF * f->slot, f->result, REF))
        return KOFUN_NOMINAL_REFERENCE;
    if (be16(map) != f->arity) return KOFUN_NOMINAL_REFERENCE;
    for (size_t i = 0; i < f->arity; ++i) {
        const uint8_t *entry = take(&s, 34);
        if (!entry || memcmp(entry, f->binders + 32 * i, 32) || be16(entry + 32) != i)
            return KOFUN_NOMINAL_REFERENCE;
    }
    const uint8_t *inputs = take(&s, 6);
    f->digest = take(&s, 32);
    if (!inputs || !f->digest || s.length) return KOFUN_NOMINAL_MALFORMED;
    if (f->layout & (1u << f->slot)) f->layout |= 256u;
    if (f->cleanup & (1u << f->slot)) f->cleanup |= 256u;
    if (be16(inputs) != f->layout || be16(inputs + 2) || be16(inputs + 4) != f->cleanup)
        return KOFUN_NOMINAL_REFERENCE;

    /* Framing excludes the template ID, its repeated owner and digest.
     * Both variable lengths have already been checked against the schema. */
    uint8_t payload[640], expected[32];
    size_t decl = 32 + f->decl->body.length, facts = f->template_record->body.length - 64;
    if (decl + facts > sizeof(payload)) return KOFUN_NOMINAL_LIMIT;
    memcpy(payload, f->decl->id, decl);
    memcpy(payload + decl, head + 32, facts);
    hash("kofun.digest.generic-body/v3", (Slice){payload, decl + facts}, expected);
    if (memcmp(expected, f->digest, 32)) return KOFUN_NOMINAL_DIGEST;
    memcpy(payload + 32, f->digest, 32);
    hash("kofun.id.generic-body/v3", (Slice){payload, 64}, expected);
    if (memcmp(expected, f->template_record->id, 32)) return KOFUN_NOMINAL_REFERENCE;
    return KOFUN_NOMINAL_OK;
}

Status kofun_kif_validate_functions(KifGenericModule *m, const uint8_t module[32]) {
    Index *index = &m->index;
    for (size_t i = 0; i < sizeof(keywords) / sizeof(*keywords); ++i) {
        uint8_t id[32];
        kofun_kif_function_symbol_id(module, keywords[i], (uint16_t)strlen(keywords[i]), id);
        if (lookup(index, id)) return KOFUN_NOMINAL_NONCANONICAL;
    }
    size_t functions = 0, binders = 0, parameters = 0;
    for (size_t i = 0; i < index->count; ++i) {
        Record *r = &index->records[i];
        if (r->kind == BODY) {
            if (r->body.length < 32) return KOFUN_NOMINAL_MALFORMED;
            Record *owner = lookup(index, r->body.bytes);
            if (!owner || owner->kind != FUNCTION || owner->body_plus_one)
                return KOFUN_NOMINAL_REFERENCE;
            if (owner->view != r->view) return KOFUN_NOMINAL_VISIBILITY;
            owner->body_plus_one = i + 1;
        } else if (r->kind == FUNCTION) {
            if (++functions > FUNCTIONS) return KOFUN_NOMINAL_LIMIT;
        } else if (r->kind == BINDER) {
            /* Type declarations have their own arity and count bounds. */
            Record *owner = lookup(index, r->body.bytes);
            if (owner && owner->kind == DECLARATION) continue;
            if (++binders > BINDERS) return KOFUN_NOMINAL_LIMIT;
        }
    }
    for (size_t i = 0; i < index->count; ++i) {
        Record *r = &index->records[i];
        if (r->kind != FUNCTION) continue;
        if (!r->body_plus_one) return KOFUN_NOMINAL_REFERENCE;
        Function f = {.decl = r, .template_record = &index->records[r->body_plus_one - 1]};
        Status status = signature(index, &f);
        if (status) return status;
        parameters += f.count;
        if (parameters > PARAMETERS) return KOFUN_NOMINAL_LIMIT;
        status = validate_body(&f);
        if (status) return status;
        m->functions[m->function_count++] = f;
    }
    return KOFUN_NOMINAL_OK;
}

static Status resolve_function(const KifGenericModule *m, const char *declaration, Function *target) {
    Slice name = {(const uint8_t *)declaration, strlen(declaration)};
    if (name.length > FUNCTION_NAME_BYTES || !identifier(name)) return KOFUN_NOMINAL_ARGUMENT;
    uint8_t id[32];
    kofun_kif_function_symbol_id(m->module_id, declaration, (uint16_t)name.length, id);
    for (size_t i = 0; i < m->function_count; ++i) {
        if (!memcmp(id, m->functions[i].decl->id, 32)) {
            *target = m->functions[i];
            break;
        }
    }
    if (!target->decl) return KOFUN_NOMINAL_NOT_FOUND;
    if (target->decl->view < m->view) return KOFUN_NOMINAL_VISIBILITY;
    return KOFUN_NOMINAL_OK;
}

/* Optional detail for a source diagnostic. The expected type borrows the
 * validated signature or the explicit type arguments for this call. */
typedef struct {
    size_t argument;
    const uint8_t *expected;
} CallMismatch;

static Status specialize(const Index *index, const Function *f, const KofunKifFunctionCall *call,
                         KofunKifFunctionAnswer *out, CallMismatch *mismatch) {
    if (call->arity != f->arity || call->count != f->count || (call->borrowed >> f->count))
        return KOFUN_NOMINAL_ARGUMENT;
    static const char profile[] = "kofun.generics-execution/v1";
    uint8_t payload[32 + 2 + REF * KOFUN_FUNCTION_ARITY + 2 + sizeof(profile) - 1];
    memcpy(payload, f->decl->id, 32);
    payload[32] = 0;
    payload[33] = (uint8_t)f->arity;
    size_t pos = 34;
    for (size_t i = 0; i < f->arity; ++i) {
        Slice arg = call->types[i];
        if (arg.length != REF || !arg.bytes || primitive(index, arg.bytes) < 0)
            return KOFUN_NOMINAL_ARGUMENT;
        memcpy(payload + pos, arg.bytes, REF);
        pos += REF;
    }
    payload[pos++] = 0;
    payload[pos++] = (uint8_t)(sizeof(profile) - 1);
    memcpy(payload + pos, profile, sizeof(profile) - 1);
    hash("kofun.function-instantiation/v1", (Slice){payload, pos + sizeof(profile) - 1}, out->instance_id);

    out->visibility = (KofunKifVisibility)f->decl->view;
    memcpy(out->declaration_id, f->decl->id, 32);
    memcpy(out->template_id, f->template_record->id, 32);
    memcpy(out->body_digest, f->digest, 32);
    out->arity = f->arity;
    memcpy(out->binder_ids, f->binders, 32 * f->arity);
    out->count = f->count;
    out->result_slot = f->slot;
    out->layout_inputs = f->layout;
    out->cleanup_inputs = f->cleanup;
    memcpy(out->modes, f->modes, f->count);
    for (unsigned i = 0; i < f->count; ++i) {
        const uint8_t *type = f->parameters + REF * i;
        int binder = ordinal(f, type);
        if (binder >= 0) type = call->types[binder].bytes;
        Slice value = call->values[i];
        if (!value.bytes || !same(value, (Slice){type, REF})) {
            if (mismatch) *mismatch = (CallMismatch){i + 1, type};
            return KOFUN_NOMINAL_ARGUMENT;
        }
        memcpy(out->parameters[i], type, REF);
        if (primitive(index, type) == 2) {
            unsigned bit = 1u << i;
            out->text |= bit;
            if (f->modes[i] == TAKE) {
                if (call->borrowed & bit) {
                    if (mismatch) *mismatch = (CallMismatch){i + 1, NULL};
                    return KOFUN_NOMINAL_ARGUMENT;
                }
                out->taken |= bit;
            }
        }
    }
    memcpy(out->result, out->parameters[f->slot], REF);
    if (out->text & (1u << f->slot)) out->text |= 256u;
    /* A returned take transfers to the result. The other owned inputs
     * still require cleanup in reverse parameter order. */
    out->cleanup = out->taken & ~(1u << f->slot);
    return KOFUN_NOMINAL_OK;
}

KofunKifNominalStatus kofun_kif_function_lookup(
    const uint8_t *bytes, size_t length, const KofunKifFunctionQuery *q,
    KofunKifFunctionAnswer *answers, size_t capacity
) {
    if (!bytes || !q || !answers || !q->declaration || !q->calls || !q->call_count ||
        capacity < q->call_count || zero_id(q->provider_package) || zero_id(q->provider_module) ||
        zero_id(q->requesting_package)) return KOFUN_NOMINAL_ARGUMENT;
    if (q->call_count > KOFUN_FUNCTION_CALLS) return KOFUN_NOMINAL_LIMIT;
    KifGenericModule *m;
    Status status = kif_generic_open((Slice){bytes, length}, q->provider_package,
        q->provider_module, q->requesting_package, &m, NULL);
    if (status) return status;
    Function f = {0};
    status = resolve_function(m, q->declaration, &f);
    KofunKifFunctionAnswer *pending = NULL;
    if (!status) {
        pending = calloc(q->call_count, sizeof(*pending));
        if (!pending) status = KOFUN_NOMINAL_MEMORY;
    }
    const uint8_t *instances[INSTANCES];
    size_t count = 0;
    for (size_t i = 0; !status && i < q->call_count; ++i) {
        status = specialize(&m->index, &f, &q->calls[i], &pending[i], NULL);
        if (status) break;
        const uint8_t *id = pending[i].instance_id;
        size_t j = 0;
        while (j < count && memcmp(instances[j], id, 32)) ++j;
        if (j == count) {
            if (count == INSTANCES) status = KOFUN_NOMINAL_LIMIT;
            else instances[count++] = id;
        }
    }
    if (!status) memcpy(answers, pending, q->call_count * sizeof(*answers));
    free(pending);
    kif_generic_close(m);
    return status;
}
