/* Execute the maintained C half, including faulted lookups at the real guard.
 * Injection belongs only to this fixture, never to the compiler's host policy. */
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
static int pair_stat(const char *path, struct stat *result) {
    const char *fault = getenv("KOFUN_PAIR_STAT_FAULT");
    if (fault != NULL && strcmp(path, fault) == 0) {
        const char *code = getenv("KOFUN_PAIR_STAT_ERRNO");
        errno = EACCES;
        if (code != NULL) {
            if (strcmp(code, "EIO") == 0) errno = EIO;
            if (strcmp(code, "EOVERFLOW") == 0) errno = EOVERFLOW;
            if (strcmp(code, "EPERM") == 0) errno = EPERM;
            if (strcmp(code, "ENOTDIR") == 0) errno = ENOTDIR;
            if (strcmp(code, "ELOOP") == 0) errno = ELOOP;
        }
        return -1;
    }
    return stat(path, result);
}
#define stat(path, result) pair_stat(path, result)
#define main stage2_seed_main
#ifndef KOFUN_PAIR_COMPILER
#define KOFUN_PAIR_COMPILER "../../../bootstrap/stage2/compiler.c"
#endif
#include KOFUN_PAIR_COMPILER
#undef main
#undef stat

/* Fill the table with real, distinct starts. An odd stride visits every slot
 * of the power-of-two table before wrapping to the first one. */
static int check_function_ends(void) {
    const char body[] = "fn f() -> Int { return len(\"}\") # }\n}";
    size_t length = sizeof(body) - 1;
    size_t stride = length | 1u;
    size_t size = (FUNCTION_END_SLOTS + 1) * stride;
    char *source = allocate(size + 1);
    memset(source, ' ', size);
    for (size_t at = 0; at < size; at += stride) memcpy(source + at, body, length);
    source[size] = '\0';
    FunctionEndCache outer = {.source = source};
    function_end_cache = &outer;
    for (size_t at = 0; at < size; at += stride) {
        if (function_end(source, (int64_t)at) != (int64_t)(at + length)) return 1;
    }
    if (function_end(source, 0) != (int64_t)length ||
        function_end("fn f() -> Int {", 0) != -1) return 2;

    /* A nested lowering must own a separate cache and restore its caller's
     * table on both success and refusal, even when the first offset is 0. */
    const char *good = "fn main() -> Int { return 0 }";
    const char *bad = "fn main() -> Int { return unknown_function() }";
    const char *inputs[] = {good, bad, good};
    for (size_t i = 0; i < 3; ++i) {
        char *hir = build_scope_hir(inputs[i]);
        if (strncmp(hir, "error[", 6) == 0) return 3;
        char *result = lower_c(inputs[i], hir);
        if ((strncmp(result, "error[", 6) == 0) != (i == 1)) return 4;
        if (function_end_cache != &outer) return 5;
        free(result);
        free(hir);
    }
    function_end_cache = NULL;
    free(source);
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--pair-function-ends") == 0) {
        return check_function_ends();
    }
    if (argc == 4 && strcmp(argv[1], "--pair-scalar") == 0) {
        size_t length = strlen(argv[2]) / 2;
        char *value = allocate(length + 1);
        for (size_t i = 0; i < length; ++i) {
            unsigned byte = 0;
            if (sscanf(argv[2] + i * 2, "%2x", &byte) != 1) return 2;
            value[i] = (char)byte;
        }
        value[length] = '\0';
        Stage2Scalar scalar = stage2_unicode_scalar_at(value, length, strtoll(argv[3], NULL, 10));
        printf("%d|%" PRIu32 "\n", scalar.status, scalar.value);
        free(value);
        return 0;
    }
    if (argc == 3 && strcmp(argv[1], "--pair-name") == 0) {
        char *name = c_identifier_name(argv[2]);
        puts(name);
        free(name);
        return 0;
    }
    if (argc == 4 && strcmp(argv[1], "--pair-identity") == 0) {
        printf("%d\n", stage2_same_file(argv[2], argv[3]));
        return 0;
    }
    if (argc == 3 && strcmp(argv[1], "--pair-validate") == 0) {
        char *source = read_file(argv[2]);
        KofunUnicodeError error;
        if (!kofun_unicode_validate_source((const uint8_t *)source, strlen(source), &error)) {
            char message[1024];
            kofun_unicode_format_error(&error, "en", message, sizeof(message));
            puts(message);
        }
        free(source);
        return 0;
    }
    if (argc == 3 && strcmp(argv[1], "--pair-lower") == 0) {
        char *source = read_file(argv[2]);
        char *hir = build_scope_hir(source);
        char *output = strncmp(hir, "error[", 6) == 0 ? owned_text(hir) : lower_c(source, hir);
        fputs(output, stdout);
        free(output);
        free(hir);
        free(source);
        return 0;
    }
    return stage2_seed_main(argc, argv);
}
