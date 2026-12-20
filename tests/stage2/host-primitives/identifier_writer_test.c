/* Exercise the actual generated code, including the existing Bytes allocation
 * budget. Only completed spellings are sent to stdout. */
#define KOFUN_BYTES_INJECT_ALLOC_BUDGET 64
#define main identifier_writer_main
#include "identifier_writer.c"
#undef main

#define CHECK(test) do { \
    if (!(test)) { fprintf(stderr, "identifier writer line %d: %s\n", __LINE__, #test); exit(1); } \
} while (0)

static void refused(KofunBytesValue *out, const char *source,
                    int64_t start, int64_t stop, int64_t expected) {
    unsigned char bytes[65536];
    KofunBytesValue before = *out;
    memcpy(bytes, out->data, out->length);
    CHECK(kofun_fn_append_identifier(out, source, start, stop) == expected);
    CHECK(!kofun_failed);
    CHECK(before.data == out->data && before.capacity == out->capacity);
    CHECK(before.length == out->length && memcmp(bytes, out->data, out->length) == 0);
}

static void check_limits(void) {
    KofunBytesValue out = stage2_bytes_empty();
    /* One spare byte makes a missing reservation observable as a partial 'k'. */
    const char *prefix = "0123456789abcde";
    const char *name = "\xe5\x8f\xa4" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    CHECK(strlen(name) == 34);
    stage2_bytes_assign_text(&out, prefix);
    CHECK(out.length == 15 && out.capacity == 16);
    refused(&out, name, -1, 3, 1);
    refused(&out, name, 0, 0, 1);
    refused(&out, name, 0, 35, 1);
    refused(&out, name, 0, 2, 1); /* end inside the first scalar */
    kofun_bytes_alloc_budget = 0;
    refused(&out, name, 0, 34, 3);
    kofun_bytes_alloc_budget = 1;
    CHECK(kofun_fn_append_identifier(&out, name, 0, 34) == 0);
    CHECK(out.length == 15 + 257 && memcmp(out.data, prefix, 15) == 0);
    CHECK(kofun_bytes_alloc_budget == 0);
    kofun_bytes_release(&out);

    kofun_bytes_alloc_budget = 2;
    stage2_bytes_assign_zeroed(&out, 65536 - 257);
    CHECK(out.length == 65536 - 257);
    CHECK(kofun_fn_append_identifier(&out, name, 0, 34) == 0);
    CHECK(out.length == 65536 && out.data[65535] == '1');
    CHECK(kofun_bytes_alloc_budget == 0);
    kofun_bytes_release(&out);

    kofun_bytes_alloc_budget = 1;
    stage2_bytes_assign_zeroed(&out, 65536 - 256);
    CHECK(out.length == 65536 - 256);
    refused(&out, name, 0, 34, 2);
    kofun_bytes_release(&out);
}

static void check_retained(void) {
    KofunBytesValue out = stage2_bytes_empty();
    kofun_bytes_alloc_budget = 32;
    CHECK(kofun_fn_fill_names(&out) == 0 && !kofun_failed);
    CHECK(kofun_text_next_slot == 0);
    size_t pos = 0;
    for (int i = 0; i <= 5000; ++i) {
        char expected[16];
        int n = snprintf(expected, sizeof expected, "n%d", i);
        CHECK(n > 0 && (size_t)n < sizeof expected && pos + (size_t)n <= out.length);
        CHECK(memcmp(out.data + pos, expected, (size_t)n) == 0);
        pos += (size_t)n;
    }
    CHECK(pos == out.length);
    char extra[10001];
    memset(extra, 'a', sizeof extra - 1);
    extra[sizeof extra - 1] = '\0';
    kofun_bytes_alloc_budget = 0;
    refused(&out, extra, 0, 10000, 3);
    kofun_bytes_release(&out);
}

/* Compare the first failure on every two-byte input, including a NUL
 * before, during or after an invalid scalar. Do not expose numeric tags. */
static void text_pairs(void) {
    unsigned char input[2];
    KofunBytesValue view = {2, 2, input};
    for (unsigned i = 0; i < 65536; ++i) {
        input[0] = (unsigned char)(i / 256);
        input[1] = (unsigned char)(i % 256);
        KofunBytesStatus s = stage2_bytes_text_check(&view, 0, 2);
        if (s.tag == KOFUN_BYTES_SUCCEEDED) putchar('V');
        else if (s.tag == KOFUN_BYTES_TEXT_CONTAINS_NUL) putchar('N');
        else { CHECK(s.tag == KOFUN_BYTES_INVALID_UTF8); putchar('U'); }
    }
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--text-pairs") == 0) {
        text_pairs();
        return 0;
    }
    if (argc == 1) {
        check_limits();
        check_retained();
        return 0;
    }
    /* Input is a source span in "fn NAME()". The caller owns the prefix. */
    CHECK(argc == 2 && strlen(argv[1]) > 5);
    KofunBytesValue out = stage2_bytes_empty();
    stage2_bytes_assign_text(&out, "kofun_fn_");
    CHECK(out.length == 9);
    CHECK(kofun_fn_append_identifier(&out, argv[1], 3, (int64_t)strlen(argv[1]) - 2) == 0);
    CHECK(!kofun_failed && kofun_text_next_slot == 0);
    CHECK(fwrite(out.data, 1, out.length, stdout) == out.length);
    kofun_bytes_release(&out);
    return 0;
}
