/* The O0 producer uses the same checked projections as the production
 * adapter. The hosted half delegates only source Unicode validation here. */
#define main stage2_seed_main
#define KOFUN_STAGE2_NOMINAL_API 1
#include "../../../../bootstrap/stage2/compiler.c"
#undef KOFUN_STAGE2_NOMINAL_API
#undef main

int main(int argc, char **argv) {
    if (argc < 3 || argc > 4) return 2;
    size_t length = 0;
    char *source = read_file_with_length(argv[2], &length);
    int status = 2;
    if (argc == 3 && !strcmp(argv[1], "--validate")) {
        KofunUnicodeError error;
        if (!kofun_unicode_validate_source((const uint8_t *)source, length, &error)) {
            char message[1024];
            kofun_unicode_format_error(&error, "en", message, sizeof(message));
            puts(message);
        }
        status = 0;
    } else if (argc == 4 && (!strcmp(argv[1], "--function") ||
                            !strcmp(argv[1], "--nominal") || !strcmp(argv[1], "--combined"))) {
        status = 3;
        if (length <= 65536 && !memchr(source, 0, length)) {
            char *hex;
            if (!strcmp(argv[1], "--function")) hex = kif_function_document(source, argv[3]);
            else if (!strcmp(argv[1], "--nominal")) hex = kif_nominal_document(source, argv[3]);
            else hex = kif_combined_document(source, argv[3], NULL);
            if (!cp_error_p(hex)) {
                puts(hex);
                status = 0;
            }
            free(hex);
        }
    }
    free(source);
    return status;
}
