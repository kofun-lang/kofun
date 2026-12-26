/* Hand-written positive control for the layout checker. No compiler output
 * is read from this file in the generated-C test. */
#include <stdbool.h>
#include <stdint.h>

typedef struct { uint8_t tag; } Flag;
typedef struct { uint8_t tag; } OtherFlag;
typedef struct { uint8_t tag; bool payload_Some; } OptBool;
typedef struct { uint8_t tag; int64_t payload_Some; } OptInt;
typedef struct { bool f_a, f_b, f_c, f_d, f_e, f_f, f_g, f_h, f_i; } Nine;

typedef struct {
    uint8_t tag;
    union { int64_t payload_Left; const char *payload_Right; };
} IntText;

typedef struct {
    uint8_t tag;
    union { const char *payload_Left; int64_t payload_Right; };
} TextInt;

typedef struct {
    uint8_t tag;
    union { Nine payload_Left; int64_t payload_Right; };
} NineInt;

static Flag kofun_fn_flag_up(void) { return (Flag){.tag = 0}; }
static Flag kofun_fn_flag_down(void) { return (Flag){.tag = 1}; }
static OtherFlag kofun_fn_other_up(void) { return (OtherFlag){.tag = 0}; }
static OtherFlag kofun_fn_other_down(void) { return (OtherFlag){.tag = 1}; }
static OptBool kofun_fn_absent(void) { return (OptBool){0}; }
static OptBool kofun_fn_present(void) { return (OptBool){1, true}; }
static OptInt kofun_fn_missing(void) { return (OptInt){0}; }
static OptInt kofun_fn_number(void) { return (OptInt){1, 42}; }
static IntText kofun_fn_left_number(void) {
    return (IntText){.tag = 0, .payload_Left = 7};
}
static IntText kofun_fn_right_text(void) {
    return (IntText){.tag = 1, .payload_Right = "right"};
}
static TextInt kofun_fn_left_text(void) {
    return (TextInt){.tag = 0, .payload_Left = "left"};
}
static TextInt kofun_fn_right_number(void) {
    return (TextInt){.tag = 1, .payload_Right = 9};
}
static Nine kofun_fn_bits(void) {
    return (Nine){true, false, true, false, true, false, true, false, true};
}
static NineInt kofun_fn_nested(void) {
    return (NineInt){.tag = 0, .payload_Left = kofun_fn_bits()};
}
static NineInt kofun_fn_fallback(void) {
    return (NineInt){.tag = 1, .payload_Right = 17};
}

int main(void) {
    (void)kofun_fn_flag_up;
    (void)kofun_fn_flag_down;
    (void)kofun_fn_other_up;
    (void)kofun_fn_other_down;
    (void)kofun_fn_absent;
    (void)kofun_fn_present;
    (void)kofun_fn_missing;
    (void)kofun_fn_number;
    (void)kofun_fn_left_number;
    (void)kofun_fn_right_text;
    (void)kofun_fn_left_text;
    (void)kofun_fn_right_number;
    (void)kofun_fn_nested;
    (void)kofun_fn_fallback;
    return 0;
}
