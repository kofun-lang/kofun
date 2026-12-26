/* The allocation seam is local to this translation unit. Only clone's
 * attempts are counted for refusal, while every live block is tracked. */
#include <inttypes.h>
#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned long seam_attempts;
static unsigned long seam_refuse_at;
static unsigned long seam_refused;
static long seam_live;

static bool seam_refuses(void) {
    ++seam_attempts;
    if (seam_refuse_at != 0 && seam_attempts == seam_refuse_at) {
        ++seam_refused;
        return true;
    }
    return false;
}

static void *seam_malloc(size_t size) {
    if (seam_refuses()) return NULL;
    void *block = malloc(size);
    if (block != NULL) ++seam_live;
    return block;
}

static void *seam_realloc(void *old, size_t size) {
    if (seam_refuses()) return NULL;
    void *block = realloc(old, size);
    if (block != NULL && old == NULL) ++seam_live;
    return block;
}

static void seam_free(void *block) {
    if (block != NULL) --seam_live;
    free(block);
}

#define malloc(size) seam_malloc(size)
#define realloc(old, size) seam_realloc(old, size)
#define free(block) seam_free(block)
#define main generated_main
#include "clone.c"
#undef main
#undef free
#undef realloc
#undef malloc

int main(void) {
    const char literal[] = "123456789012345678901234567890.12";
    KofunFixed__2 source;
    if (kofun_decimal_from_literal(literal, sizeof(literal) - 1, &source.value)
        != KOFUN_DECIMAL_OK) return 1;
    KofunDecimal expected;
    if (kofun_decimal_from_literal(literal, sizeof(literal) - 1, &expected)
        != KOFUN_DECIMAL_OK) return 2;
    uint32_t *original = source.value.limbs;
    long baseline = seam_live;
    for (unsigned long n = 1; n <= 4096; ++n) {
        seam_attempts = 0;
        seam_refuse_at = n;
        seam_refused = 0;
        KofunFixedResult__2 result = kofun_fn_duplicate(&source);
        seam_refuse_at = 0;
        if (kofun_failed || source.value.limbs != original ||
            !kofun_decimal_equal(&source.value, &expected)) return 3;
        if (seam_refused) {
            if (result.ok || result.code != KOFUN_DECIMAL_MEMORY ||
                result.value.limbs || result.value.limb_count ||
                result.value.sign || result.value.scale || seam_live != baseline) return 4;
        } else {
            if (n == 1 || !result.ok || result.value.limbs == original ||
                !kofun_decimal_equal(&result.value, &expected)) return 5;
        }
        kofun_fixed_drop(&result.value);
        if (seam_live != baseline) return 6;
        if (!seam_refused) {
            kofun_fixed_drop(&source.value);
            kofun_decimal_free(&expected);
            if (seam_live != 0) return 7;
            printf("PASS: clone D004 at all %lu allocations; source intact and no live blocks\n", n - 1);
            return 0;
        }
    }
    return 8;
}
