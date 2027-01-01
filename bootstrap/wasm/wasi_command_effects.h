/* Preview 1 adapters for #1300. The host sees only the value parameters
 * and a checked borrow of this operation's output. */
enum {
    CLOCK_WRONG_ID = 1 << 16,
    CLOCK_OVERFLOW = 2 << 16
};

static Buffer clock_body(const Parser *p, uint32_t host) {
    enum { ID, PRECISION, OUT, ERROR };
    Buffer b = {0};
    wcm_locals(&b, 1, 0);
    wcm_get(&b, PRECISION);
    wcm_i64(&b, INT64_MAX);
    byte(&b, WCM_OP_I64_GT_U);
    wcm_trap_if(&b);
    wcm_get(&b, ID);
    wcm_i32(&b, 1); /* __WASI_CLOCKID_MONOTONIC */
    byte(&b, OP_I32_NE);
    wcm_if(&b);
    wcm_i32(&b, CLOCK_WRONG_ID);
    byte(&b, OP_RETURN);
    wcm_end(&b);

    command_extent(&b, p, OUT, -1, 0);
    wcm_get(&b, OUT);
    wcm_i64(&b, 0);
    wcm_memory(&b, WCM_OP_I64_STORE, 3, 0);
    wcm_get(&b, ID);
    wcm_get(&b, PRECISION);
    wcm_get(&b, OUT);
    instruction_index(&b, OP_CALL, host);
    command_errno(&b, ERROR);
    wcm_get(&b, ERROR);
    wcm_if(&b);
    wcm_return_local(&b, ERROR);
    wcm_end(&b);
    /* Compare unsigned, before exposing the result as a signed Kofun Int. */
    wcm_get(&b, OUT);
    wcm_memory(&b, WCM_OP_I64_LOAD, 3, 0);
    wcm_i64(&b, INT64_MAX);
    byte(&b, WCM_OP_I64_GT_U);
    wcm_if(&b);
    wcm_i32(&b, CLOCK_OVERFLOW);
    byte(&b, OP_RETURN);
    wcm_end(&b);
    wcm_i32(&b, 0);
    wcm_end(&b);
    return b;
}

static Buffer random_body(const Parser *p, uint32_t host) {
    enum { REF, LENGTH, CURSOR, ERROR };
    Buffer b = {0};
    wcm_locals(&b, 2, 0);
    command_extent(&b, p, REF, LENGTH, RANDOM_LIMIT);
    command_clear_bytes(&b, REF, LENGTH, CURSOR);
    wcm_get(&b, REF);
    wcm_i32(&b, WCM_HEADER_BYTES);
    byte(&b, OP_I32_ADD);
    wcm_get(&b, LENGTH);
    instruction_index(&b, OP_CALL, host);
    command_errno(&b, ERROR);
    wcm_get(&b, ERROR);
    wcm_if(&b);
    command_clear_bytes(&b, REF, LENGTH, CURSOR);
    wcm_return_local(&b, ERROR);
    wcm_end(&b);
    wcm_get(&b, REF);
    wcm_get(&b, LENGTH);
    wcm_extend_u(&b);
    wcm_memory(&b, WCM_OP_I64_STORE, 3, 0);
    wcm_i32(&b, 0);
    wcm_end(&b);
    return b;
}

static void emit_command_exit(Buffer *b, const Parser *p, uint32_t status) {
    wcm_get(b, status);
    wcm_i64(b, 255);
    byte(b, WCM_OP_I64_GT_U); /* rejects negative Ints too */
    wcm_trap_if(b);
    wcm_get(b, status);
    wcm_wrap(b);
    instruction_index(b, OP_CALL, command_index(p, HOST_EXIT));
    byte(b, OP_UNREACHABLE); /* proc_exit must never return */
}

/* A clock or random adapter has the same signature as its import. The
 * stream adapters take a byte object and capacity in place of raw iovecs.
 * Only the functions selected by command_hosts are declared or emitted. */
static void command_signatures(const Parser *p, Buffer *types, Buffer *functions,
                               Buffer *hosts, uint32_t first) {
    uint32_t index = first;
    for (HostField field = HOST_READ; field < HOST_COUNT; ++field) {
        if (!command_uses(p, field)) continue;
        command_import(hosts, command_hosts[field].name, index);
        switch (field) {
        case HOST_READ:
        case HOST_WRITE:
            wcm_type(types, 4, 1);
            wcm_type(types, 3, 1);
            uleb(functions, ++index);
            break;
        case HOST_CLOCK: {
            static const uint8_t signature[] = {0x60, 3, 0x7f, 0x7e, 0x7f, 1, 0x7f};
            bytes(types, signature, sizeof(signature));
            uleb(functions, index);
            break;
        }
        case HOST_RANDOM:
            wcm_type(types, 2, 1);
            uleb(functions, index);
            break;
        case HOST_EXIT:
            wcm_type(types, 1, 0);
            break;
        case HOST_CLOSE:
            wcm_type(types, 1, 1);
            break;
        case HOST_PRESTAT:
            wcm_type(types, 2, 1);
            break;
        case HOST_PRESTAT_NAME:
            wcm_type(types, 3, 1);
            break;
        case HOST_PATH_OPEN: {
            /* fd, lookup flags, name, length, open flags, base and
             * inheriting rights (both i64), descriptor flags, out fd */
            static const uint8_t signature[] = {
                0x60, 9, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7e, 0x7e, 0x7f, 0x7f, 1, 0x7f
            };
            bytes(types, signature, sizeof(signature));
            break;
        }
        default:
            fatal("invalid command import");
        }
        ++index;
    }
    if (command_uses(p, HOST_PATH_OPEN)) {
        wcm_type(types, 4, 1);
        wcm_type(types, 2, 1);
        uleb(functions, index);     /* file open */
        uleb(functions, index + 1); /* file read and close */
        uleb(functions, index + 1); /* name UTF-8 validation */
    }
}

static void command_adapters(const Parser *p, Buffer *code) {
    if (command_uses(p, HOST_READ))
        wcm_append_body(code, stream_body(p, true, command_index(p, HOST_READ)));
    if (command_uses(p, HOST_WRITE))
        wcm_append_body(code, stream_body(p, false, command_index(p, HOST_WRITE)));
    if (command_uses(p, HOST_CLOCK))
        wcm_append_body(code, clock_body(p, command_index(p, HOST_CLOCK)));
    if (command_uses(p, HOST_RANDOM))
        wcm_append_body(code, random_body(p, command_index(p, HOST_RANDOM)));
    if (command_uses(p, HOST_PATH_OPEN)) {
        wcm_append_body(code, file_open_body(p));
        wcm_append_body(code, file_read_body(p));
        wcm_append_body(code, wcm_utf8_check_body(WCM_FAULT_NONE, p->streams.end));
    }
}
