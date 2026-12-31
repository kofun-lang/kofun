#ifndef KOFUN_STAGE2_KIF_FUNCTION_H
#define KOFUN_STAGE2_KIF_FUNCTION_H

#include "kif_nominal.h"

#define KOFUN_FUNCTION_ARITY 2u
#define KOFUN_FUNCTION_VALUES 8u
#define KOFUN_FUNCTION_CALLS 512u

/* Use the same TypeRef wire slices and refusal codes as nominal v3.
 * A set bit in borrowed marks a borrowed actual argument. */
typedef struct {
    size_t arity, count;
    KofunKifNominalRef types[KOFUN_FUNCTION_ARITY];
    KofunKifNominalRef values[KOFUN_FUNCTION_VALUES];
    unsigned borrowed;
} KofunKifFunctionCall;

typedef struct {
    uint8_t provider_package[32];
    uint8_t provider_module[32];
    uint8_t requesting_package[32];
    const char *declaration;
    const KofunKifFunctionCall *calls;
    size_t call_count;
} KofunKifFunctionQuery;

typedef struct {
    KofunKifVisibility visibility;
    uint8_t declaration_id[32], template_id[32], body_digest[32];
    size_t arity;
    uint8_t binder_ids[KOFUN_FUNCTION_ARITY][32];
    uint8_t instance_id[32];
    size_t count, result_slot;
    uint8_t parameters[KOFUN_FUNCTION_VALUES][33], result[33];
    uint8_t modes[KOFUN_FUNCTION_VALUES];
    /* Bits 0..7 designate arguments, bit 8 the result. The first two
     * masks are open inputs. The rest are specialized for this call. */
    unsigned layout_inputs, cleanup_inputs;
    unsigned text, taken, cleanup;
} KofunKifFunctionAnswer;

/* Resolve all calls to one declaration as a single instantiation context.
 * Validate both views before substitution. Each answer owns its bytes and
 * no answer is written if any record or any call fails. */
KofunKifNominalStatus kofun_kif_function_lookup(
    const uint8_t *bytes, size_t length, const KofunKifFunctionQuery *query,
    KofunKifFunctionAnswer *answers, size_t capacity
);

#endif
