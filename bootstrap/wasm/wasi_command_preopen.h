/* #1301. One owned File may be live between a successful open and the
 * consuming read at the start of the Ok arm. No source operation can
 * observe or supply its integer descriptor. */
enum {
    PREOPEN_NAME_LIMIT = 255,
    PREOPEN_COUNT_LIMIT = 64,
    PREOPEN_BADF = 8, /* end of the ordered Preview 1 preopen table */
    PREOPEN_MISSING = 2 << 16,
    PREOPEN_LIMIT = 3 << 16,
    PREOPEN_DISCOVERY_ERROR = 4 << 16,
    PREOPEN_OPEN_ERROR = 5 << 16,
    PREOPEN_READ_ERROR = 6 << 16,
    PREOPEN_CLOSE_ERROR = 7 << 16
};

/* The command subset accepts known UTF-8 Bytes only. Preserve every byte,
 * including leading dots in ordinary names. Do not strip a BOM, normalize
 * separators, resolve dot components or consult the build machine. */
static bool preopen_name(const uint8_t *s, size_t length, bool guest) {
    if (!length || length > (guest ? PREOPEN_NAME_LIMIT : 4096)) return false;
    if (guest && s[0] != '/') return false;
    size_t first = guest ? 1 : 0;
    if (length - first >= 3 && memcmp(s + first, "\xef\xbb\xbf", 3) == 0) return false;
    unsigned depth = 0;
    for (size_t i = first; i <= length; ++i) {
        if (i < length && s[i] != '/') {
            if (s[i] == 0 || s[i] == '\\') return false;
            continue;
        }
        size_t n = i - first;
        if (n >= 2 && s[first + 1] == ':' &&
            ((s[first] >= 'a' && s[first] <= 'z') ||
             (s[first] >= 'A' && s[first] <= 'Z'))) return false;
        if (!n || n > 255 || ++depth > 64 ||
            (n == 1 && s[first] == '.') ||
            (n == 2 && s[first] == '.' && s[first + 1] == '.')) return false;
        first = i + 1;
    }
    return true;
}

static bool parse_preopen(Parser *p, size_t line, Statement *step, StreamValue *value) {
    if (consume_word(p, "open")) {
        if (!expect(p, TOKEN_LEFT_PAREN, "expected Preopen.open(edit dir, name)") ||
            !expect_word(p, "edit", "Preopen.open requires edit on its directory")) return false;
        int dir = command_handle(p, COMMAND_PREOPEN);
        if (dir < 0 || !expect(p, TOKEN_COMMA, "expected a relative Bytes name")) return false;
        if (!command_use(p, COMMAND_PREOPEN, line,
                         "E404: Preopen.open requires the preopen-read manifest grant")) return false;
        int name = stream_local(p, VALUE_BYTES, "Preopen.open requires a Bytes name");
        if (name < 0) return false;
        if (!p->bindings[name].stream.relative_name) {
            parse_error_at(p, "E405: Preopen.open requires a bounded relative literal Bytes path", line);
            return false;
        }
        if (!p->streams.unreachable && !p->streams.preopen_scratch) {
            /* A prestat record is eight bytes. Once a guest name matches,
             * reuse that record for the opened descriptor. */
            StreamValue scratch = {0};
            if (!stream_storage(p, &scratch, PREOPEN_NAME_LIMIT)) return false;
            p->streams.preopen_scratch = scratch.address;
        }
        step->kind = STATEMENT_FILE_OPEN;
        step->stream = p->bindings[dir].stream;
        step->path = p->bindings[name].stream;
        value->kind = VALUE_OPEN_RESULT;
        return true;
    }
    if (!expect_word(p, "read", "Preopen supports only open and consuming read") ||
        !expect(p, TOKEN_LEFT_PAREN, "expected Preopen.read(take file, bound)") ||
        !expect_word(p, "take", "Preopen.read consumes its File")) return false;
    int file = stream_local(p, VALUE_FILE, "Preopen.read requires a live File");
    if (file < 0 || !expect(p, TOKEN_COMMA, "expected a file byte bound")) return false;
    if (p->token.kind != TOKEN_INTEGER || p->token.magnitude > STREAM_LIMIT) {
        parse_error(p, "Preopen.read requires a literal bound in 0..65536");
        return false;
    }
    /* One extra byte distinguishes exact EOF from a truncated result. */
    if (!stream_storage(p, value, (size_t)p->token.magnitude + 1)) return false;
    next_token(p);
    value->kind = VALUE_READ_RESULT;
    value->result_slot = p->bindings[file].stream.result_slot;
    p->bindings[file].stream.kind = VALUE_CONSUMED;
    step->kind = STATEMENT_FILE_READ;
    step->stream = *value;
    /* The spare byte is never part of the public Bytes. */
    if (!p->streams.unreachable) --value->capacity;
    return true;
}

enum { FILE_OPEN_HELPER, FILE_READ_HELPER, FILE_UTF8_HELPER, FILE_HELPERS };

static uint32_t file_helper(const Parser *p, unsigned which) {
    /* HOST_EXIT is the first import without a one-to-one private adapter. */
    return command_adapter(p, HOST_EXIT) + which;
}

static void emit_preopen(const Parser *p, const Statement *step, Buffer *body) {
    if (!step->stream.address) return; /* statically unreachable */
    wcm_i32(body, step->stream.address);
    wcm_i32(body, step->stream.capacity);
    if (step->kind == STATEMENT_FILE_OPEN) {
        wcm_i32(body, step->path.address);
        wcm_i32(body, step->path.capacity);
        instruction_index(body, OP_CALL, file_helper(p, FILE_OPEN_HELPER));
    } else {
        instruction_index(body, OP_CALL, file_helper(p, FILE_READ_HELPER));
    }
    wcm_extend_u(body);
    wcm_set(body, (uint32_t)step->binding);
}

static void file_error(Buffer *b, uint32_t status, int tag) {
    wcm_get(b, status);
    wcm_if(b);
    wcm_get(b, status);
    wcm_i32(b, tag);
    byte(b, OP_I32_OR);
    byte(b, OP_RETURN);
    wcm_end(b);
}

static void file_literal(Buffer *b, const Parser *p, uint32_t ref, uint32_t size,
                         uint32_t maximum) {
    command_extent(b, p, ref, (int)size, maximum);
    wcm_get(b, ref);
    wcm_memory(b, WCM_OP_I64_LOAD, 3, 0);
    wcm_get(b, size);
    wcm_extend_u(b);
    byte(b, OP_I64_NE);
    wcm_trap_if(b);
}

/* Scan only the supplied guest aliases, in descriptor order. A failed
 * comparison never issues path_open. A successful one takes FD_READ and
 * zero inheriting rights. No flags, including SYMLINK_FOLLOW, are set. */
static Buffer file_open_body(const Parser *p) {
    enum { DIR, DIR_LEN, PATH, PATH_LEN, FD, STATUS, LEN, POS, MATCH, FILE_FD, SLOTS };
    Buffer b = {0};
    uint32_t record = p->streams.preopen_scratch;
    uint32_t name = record + WCM_HEADER_BYTES;
    wcm_locals(&b, SLOTS - 4, 0);
    file_literal(&b, p, DIR, DIR_LEN, PREOPEN_NAME_LIMIT);
    file_literal(&b, p, PATH, PATH_LEN, 4096);
    wcm_i32(&b, 3);
    wcm_set(&b, FD);
    wcm_loop(&b);
    /* Poison the tag and size. Preview 1 does not specify padding bytes. */
    wcm_i32(&b, record);
    wcm_i64(&b, -1);
    wcm_memory(&b, WCM_OP_I64_STORE, 3, 0);
    wcm_get(&b, FD);
    wcm_i32(&b, record);
    instruction_index(&b, OP_CALL, command_index(p, HOST_PRESTAT));
    command_errno(&b, STATUS);
    wcm_get(&b, STATUS);
    wcm_i32(&b, PREOPEN_BADF);
    byte(&b, WCM_OP_I32_EQ);
    wcm_if(&b);
    wcm_i32(&b, PREOPEN_MISSING);
    byte(&b, OP_RETURN);
    wcm_end(&b);
    file_error(&b, STATUS, PREOPEN_DISCOVERY_ERROR);
    wcm_i32(&b, record);
    wcm_memory(&b, WCM_OP_I32_LOAD8_U, 0, 0);
    wcm_trap_if(&b);
    wcm_i32(&b, record);
    wcm_memory(&b, WCM_OP_I32_LOAD, 2, 4);
    wcm_tee(&b, LEN);
    wcm_i32(&b, 2);
    byte(&b, WCM_OP_I32_LT_U);
    wcm_trap_if(&b);
    wcm_get(&b, LEN);
    wcm_i32(&b, PREOPEN_NAME_LIMIT);
    byte(&b, OP_I32_GT_U);
    wcm_trap_if(&b);

    /* A short provider write leaves NUL, never a previous root's name. */
    wcm_i32(&b, 0);
    wcm_set(&b, POS);
    wcm_loop(&b);
    wcm_get(&b, POS);
    wcm_i32(&b, 0);
    wcm_memory(&b, WCM_OP_I32_STORE8, 0, name);
    wcm_get(&b, POS);
    wcm_i32(&b, 1);
    byte(&b, OP_I32_ADD);
    wcm_tee(&b, POS);
    wcm_get(&b, LEN);
    byte(&b, WCM_OP_I32_LT_U);
    wcm_br_if(&b, 0);
    wcm_end(&b);
    wcm_get(&b, FD);
    wcm_i32(&b, name);
    wcm_get(&b, LEN);
    instruction_index(&b, OP_CALL, command_index(p, HOST_PRESTAT_NAME));
    command_errno(&b, STATUS);
    file_error(&b, STATUS, PREOPEN_DISCOVERY_ERROR);
    wcm_i32(&b, name);
    wcm_get(&b, LEN);
    instruction_index(&b, OP_CALL, file_helper(p, FILE_UTF8_HELPER));
    wcm_get(&b, LEN);
    byte(&b, OP_I32_NE);
    wcm_trap_if(&b);
    wcm_i32(&b, name);
    wcm_memory(&b, WCM_OP_I32_LOAD8_U, 0, 0);
    wcm_i32(&b, '/');
    byte(&b, OP_I32_NE);
    wcm_trap_if(&b);
    wcm_get(&b, LEN);
    wcm_get(&b, DIR_LEN);
    byte(&b, WCM_OP_I32_EQ);
    wcm_set(&b, MATCH);
    wcm_i32(&b, 0);
    wcm_set(&b, POS);
    wcm_loop(&b);
    wcm_get(&b, POS);
    wcm_memory(&b, WCM_OP_I32_LOAD8_U, 0, name);
    byte(&b, OP_I32_EQZ);
    wcm_trap_if(&b);
    wcm_get(&b, MATCH);
    wcm_if(&b);
    wcm_get(&b, POS);
    wcm_memory(&b, WCM_OP_I32_LOAD8_U, 0, name);
    wcm_get(&b, DIR);
    wcm_get(&b, POS);
    byte(&b, OP_I32_ADD);
    wcm_memory(&b, WCM_OP_I32_LOAD8_U, 0, WCM_HEADER_BYTES);
    byte(&b, WCM_OP_I32_EQ);
    wcm_set(&b, MATCH);
    wcm_end(&b);
    wcm_get(&b, POS);
    wcm_i32(&b, 1);
    byte(&b, OP_I32_ADD);
    wcm_tee(&b, POS);
    wcm_get(&b, LEN);
    byte(&b, WCM_OP_I32_LT_U);
    wcm_br_if(&b, 0);
    wcm_end(&b);

    wcm_get(&b, MATCH);
    wcm_if(&b);
    wcm_i32(&b, record);
    wcm_i32(&b, -1);
    wcm_memory(&b, WCM_OP_I32_STORE, 2, 0);
    wcm_get(&b, FD);
    wcm_i32(&b, 0);
    wcm_get(&b, PATH);
    wcm_i32(&b, WCM_HEADER_BYTES);
    byte(&b, OP_I32_ADD);
    wcm_get(&b, PATH_LEN);
    wcm_i32(&b, 0);
    wcm_i64(&b, 2); /* RIGHTS_FD_READ */
    wcm_i64(&b, 0);
    wcm_i32(&b, 0);
    wcm_i32(&b, record);
    instruction_index(&b, OP_CALL, command_index(p, HOST_PATH_OPEN));
    command_errno(&b, STATUS);
    file_error(&b, STATUS, PREOPEN_OPEN_ERROR);
    wcm_i32(&b, record);
    wcm_memory(&b, WCM_OP_I32_LOAD, 2, 0);
    wcm_tee(&b, FILE_FD);
    wcm_get(&b, FD);
    byte(&b, OP_I32_GT_U);
    byte(&b, OP_I32_EQZ);
    wcm_trap_if(&b);
    wcm_get(&b, FILE_FD);
    wcm_i32(&b, -1);
    byte(&b, WCM_OP_I32_EQ);
    wcm_trap_if(&b);
    wcm_i32(&b, 0);
    byte(&b, OP_RETURN);
    wcm_end(&b);

    wcm_get(&b, FD);
    wcm_i32(&b, 1);
    byte(&b, OP_I32_ADD);
    wcm_tee(&b, FD);
    wcm_i32(&b, 3 + PREOPEN_COUNT_LIMIT);
    byte(&b, WCM_OP_I32_LT_U);
    wcm_br_if(&b, 0);
    wcm_end(&b);
    wcm_i32(&b, PREOPEN_MISSING);
    wcm_end(&b);
    return b;
}

/* The read adapter borrows one descriptor. Close it before the source
 * sees either arm, retaining the read failure if cleanup also fails. */
static Buffer file_read_body(const Parser *p) {
    enum { REF, CAPACITY, FD, READ_ERROR, CLOSE_ERROR, CURSOR, SLOTS };
    Buffer b = {0};
    uint32_t record = p->streams.preopen_scratch;
    wcm_locals(&b, SLOTS - 2, 0);
    command_extent(&b, p, REF, CAPACITY, STREAM_LIMIT + 1);
    wcm_get(&b, CAPACITY);
    byte(&b, OP_I32_EQZ);
    wcm_trap_if(&b);
    command_clear_bytes(&b, REF, CAPACITY, CURSOR);
    wcm_i32(&b, record);
    wcm_memory(&b, WCM_OP_I32_LOAD, 2, 0);
    wcm_tee(&b, FD);
    wcm_i32(&b, 4);
    byte(&b, WCM_OP_I32_LT_U);
    wcm_trap_if(&b);
    wcm_get(&b, FD);
    wcm_get(&b, REF);
    wcm_get(&b, CAPACITY);
    instruction_index(&b, OP_CALL, command_adapter(p, HOST_READ));
    wcm_set(&b, READ_ERROR);
    wcm_i32(&b, record);
    wcm_i32(&b, 0);
    wcm_memory(&b, WCM_OP_I32_STORE, 2, 0);
    wcm_get(&b, FD);
    instruction_index(&b, OP_CALL, command_index(p, HOST_CLOSE));
    command_errno(&b, CLOSE_ERROR);

    /* Reaching capacity means there was at least one byte beyond the
     * declared bound, even when the requested bound was zero. */
    wcm_get(&b, READ_ERROR);
    wcm_get(&b, CLOSE_ERROR);
    byte(&b, OP_I32_OR);
    wcm_get(&b, REF);
    wcm_memory(&b, WCM_OP_I64_LOAD, 3, 0);
    wcm_get(&b, CAPACITY);
    wcm_extend_u(&b);
    byte(&b, WCM_OP_I64_GE_U);
    byte(&b, OP_I32_OR);
    wcm_if(&b);
    command_clear_bytes(&b, REF, CAPACITY, CURSOR);
    file_error(&b, READ_ERROR, PREOPEN_READ_ERROR);
    file_error(&b, CLOSE_ERROR, PREOPEN_CLOSE_ERROR);
    wcm_i32(&b, PREOPEN_LIMIT);
    byte(&b, OP_RETURN);
    wcm_end(&b);
    wcm_i32(&b, 0);
    wcm_end(&b);
    return b;
}
