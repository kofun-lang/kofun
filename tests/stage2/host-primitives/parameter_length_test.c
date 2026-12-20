/* Count the passes over the selected arguments in this translation unit.
 * Production code has no counter and no externally configurable mode. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static const char *first, *second;
static unsigned first_reads, second_reads;
static size_t measured_strlen(const char *value) {
    if (value == first) ++first_reads;
    if (value == second) ++second_reads;
    return strlen(value);
}
#define strlen measured_strlen
#define main parameter_length_main
#include "parameter-length.production.c"
#undef main
#undef strlen

#define CHECK(test) do { \
    if (!(test)) { fprintf(stderr, "parameter length line %d: %s\n", __LINE__, #test); return 1; } \
} while (0)

int main(void) {
    static char source[1048577];
    memset(source, 'a', sizeof source - 1);
    char other[] = "abc";
    first = source;
    second = other;
    CHECK(kofun_fn_scan(source, -1, 32) == -1);
    CHECK(first_reads == 0);
    CHECK(kofun_fn_scan(source, 3, 35) == 2 * 32 * 97);
    CHECK(first_reads == 1);
    CHECK(kofun_fn_sizes(source, other) == 2 * (1048576 + 3));
    CHECK(first_reads == 2 && second_reads == 1);
    CHECK(kofun_fn_shadow(other) == 2 * 3 + 10 * 2 + 90 * 3 + 5 * 4);
    CHECK(second_reads == 2);
    /* The address stays the same across calls. Its length changes twice. */
    source[1] = 0;
    CHECK(kofun_fn_last(source) == 'a');
    source[1] = 'b'; source[2] = 'c'; source[3] = 0;
    CHECK(kofun_fn_last(source) == 'c');
    source[1] = 0;
    CHECK(kofun_fn_last(source) == 'a');
    CHECK(first_reads == 5);
    CHECK(kofun_fn_effect(other) == 'a');
    CHECK(kofun_fn_at("\xe5\x8f\xa4\xf0\x90\x90\x80", 3) == 0x10400);
    CHECK(!kofun_failed);
    /* The JS driver checks the exact diagnostics in order. */
    const int64_t invalid[] = {-1, 4, 3, 1};
    for (size_t i = 0; i < sizeof invalid / sizeof invalid[0]; ++i) {
        kofun_failed = false;
        CHECK(kofun_fn_at("\xe5\x8f\xa4", invalid[i]) == 0);
        CHECK(kofun_failed);
    }
    return 0;
}
