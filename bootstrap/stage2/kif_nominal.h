#ifndef KOFUN_STAGE2_KIF_NOMINAL_H
#define KOFUN_STAGE2_KIF_NOMINAL_H

#include "kif_v1.h"

#define KOFUN_NOMINAL_ARITY 2u
#define KOFUN_NOMINAL_DEPTH 8u
/* A full binary tree at depth eight has 255 applications and 256 leaves. */
#define KOFUN_NOMINAL_REF_BYTES (255u * 35u + 256u * 33u)

typedef enum {
    KOFUN_NOMINAL_OK,
    KOFUN_NOMINAL_SCHEMA,
    KOFUN_NOMINAL_MALFORMED,
    KOFUN_NOMINAL_DIGEST,
    KOFUN_NOMINAL_PROVIDER,
    KOFUN_NOMINAL_NONCANONICAL,
    KOFUN_NOMINAL_LIMIT,
    KOFUN_NOMINAL_REFERENCE,
    KOFUN_NOMINAL_CYCLE,
    KOFUN_NOMINAL_VISIBILITY,
    KOFUN_NOMINAL_NOT_FOUND,
    KOFUN_NOMINAL_ARGUMENT,
    KOFUN_NOMINAL_MEMORY
} KofunKifNominalStatus;

typedef enum {
    KOFUN_NOMINAL_RECORD = 1,
    KOFUN_NOMINAL_ADT = 2
} KofunKifNominalShape;

/* Canonical closed TypeRef bytes from the nominal HIR. Only primitive and
 * nominal trees are concrete. The caller owns the storage for the call. */
typedef struct {
    const uint8_t *bytes;
    size_t length;
} KofunKifNominalRef;

typedef struct {
    uint8_t provider_package[32];
    uint8_t provider_module[32];
    uint8_t requesting_package[32];
    KofunKifNominalShape shape;
    const char *declaration;
    const char *member;
    size_t arity;
    KofunKifNominalRef arguments[KOFUN_NOMINAL_ARITY];
} KofunKifNominalQuery;

typedef struct {
    KofunKifVisibility visibility;
    uint8_t declaration_id[32];
    size_t arity;
    uint8_t binder_ids[KOFUN_NOMINAL_ARITY][32];
    uint8_t instance_id[32];
    size_t member_ordinal;
    /* Zero length distinguishes an empty constructor from a Unit payload.
     * Otherwise type_id identifies the primitive or closed constructed type. */
    size_t type_length;
    uint8_t type_bytes[KOFUN_NOMINAL_REF_BYTES];
    uint8_t type_id[32];
    /* The validated caller view, even for a public field read locally. */
    bool package_internal;
    uint8_t semantic_digest[32];
} KofunKifNominalAnswer;

/* Uses the caller's trusted package and module IDs. Validate both sections
 * before answering. On any error, leave the entire prior answer untouched. */
KofunKifNominalStatus kofun_kif_nominal_lookup(
    const uint8_t *bytes, size_t length,
    const KofunKifNominalQuery *query, KofunKifNominalAnswer *answer
);

#endif
