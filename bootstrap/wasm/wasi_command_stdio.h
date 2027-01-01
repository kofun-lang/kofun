/* Streams, effects and preopened files share the handle, Bytes and Result checker.
 * The root slot never crosses a host call.
 * There are no loops or recursive calls to main in this source profile.
 * Each byte object therefore needs at most one slice per invocation. */
enum {
    STREAM_LIMIT = 65536,
    RANDOM_LIMIT = 131072,
    STREAM_CHUNK = 1024,
    STREAM_IOVECS = WCM_ARENA_BASE + WCM_HEADER_BYTES,
    STREAM_COUNT = STREAM_IOVECS + 2 * WCM_IOVEC_STRIDE,
    STREAM_STORAGE = STREAM_COUNT + WCM_OBJECT_ALIGN,
    STREAM_WRITE_ZERO = 65536
};

static bool preopen_name(const uint8_t *bytes, size_t length, bool guest);
static bool parse_preopen(Parser *p, size_t line, Statement *step, StreamValue *value);
static void emit_preopen(const Parser *p, const Statement *step, Buffer *body);

static int command_authority(const Parser *p) {
    if (token_is(p, "Stdin")) return 0;
    if (token_is(p, "Stdout")) return 1;
    if (token_is(p, "Stderr")) return 2;
    if (token_is(p, "MonotonicClock")) return COMMAND_CLOCK;
    if (token_is(p, "Random")) return COMMAND_RANDOM;
    if (token_is(p, "Exit")) return COMMAND_EXIT;
    if (token_is(p, "Preopen")) return COMMAND_PREOPEN;
    return -1;
}

static bool command_qualifier(const Parser *p) {
    if (!p->wasi_command ||
        (command_authority(p) < 0 && !token_is(p, "Bytes") && !token_is(p, "IoError") &&
         !token_is(p, "ClockError") && !token_is(p, "RandomError")))
        return false;
    size_t dot = skip_trivia(p, p->cursor, NULL);
    return dot < p->length && p->source[dot] == '.';
}

static bool command_operation(Parser *p) {
    if (find_binding(p, p->token.start, p->token.length) >= 0) {
        parse_error(p, "a shadowed name cannot select a command operation");
        return false;
    }
    next_token(p);
    return expect(p, TOKEN_DOT, "expected a command operation");
}

static int stream_local(Parser *p, ValueKind kind, const char *message) {
    int slot = find_binding(p, p->token.start, p->token.length);
    if (p->token.kind != TOKEN_IDENTIFIER || slot < 0 || p->bindings[slot].stream.kind != kind) {
        parse_error(p, message);
        return -1;
    }
    next_token(p);
    return slot;
}

static int command_handle(Parser *p, int fd) {
    int slot = stream_local(p, VALUE_HANDLE, fd < COMMAND_CLOCK
        ? "expected a live standard stream handle" : "expected a live command authority");
    if (slot < 0) return -1;
    if (p->bindings[slot].stream.descriptor != (uint32_t)fd) {
        parse_error(p, fd < COMMAND_CLOCK ? "wrong standard stream handle for this operation"
                                           : "wrong command authority for this operation");
        return -1;
    }
    return slot;
}

/* Same 8-byte count prefix and alignment as the command allocator. Check
 * before narrowing. The reserved prefix holds two iovecs and the out count. */
static bool stream_storage(Parser *p, StreamValue *value, size_t size) {
    CommandStreams *io = &p->streams;
    if (io->unreachable) return true;
    uint32_t base = io->end ? io->end : STREAM_STORAGE;
    uint64_t end = base + wcm_bytes_size(size);
    end = (end + WCM_OBJECT_ALIGN - 1) & ~(uint64_t)(WCM_OBJECT_ALIGN - 1);
    if (end > wcm_ceiling_bytes(io->pages)) {
        parse_error(p, "command byte storage exceeds manifest memoryPages");
        return false;
    }
    value->address = base;
    value->capacity = (uint32_t)size;
    io->end = (uint32_t)end;
    return true;
}

static bool stream_literal(Parser *p, StreamValue *value, bool guest) {
    if (p->token.kind != TOKEN_TEXT) {
        parse_error(p, guest ? "Preopen.authorize requires a literal guest name" :
                               "Bytes.from_utf8 requires a Text literal");
        return false;
    }
    const char *start = p->token.start + 1;
    size_t n = p->token.length - 2;
    if (!profile_utf8_valid((const uint8_t *)start, n)) {
        parse_error(p, "Text literal is not well-formed UTF-8");
        return false;
    }
    Buffer decoded = {0};
    for (size_t i = 0; i < n; ++i) {
        uint8_t c = (uint8_t)start[i];
        if (c == '\\') {
            c = (uint8_t)start[++i]; /* escapes were checked by the lexer */
            if (c == 'n') c = '\n';
            else if (c == 't') c = '\t';
            else if (c == 'r') c = '\r';
            else if (c == '0') c = 0;
        }
        byte(&decoded, c);
    }
    if (decoded.length > STREAM_LIMIT) {
        parse_error(p, "command byte length exceeds 65536");
        free(decoded.data);
        return false;
    }
    if (guest && !preopen_name(decoded.data, decoded.length, true)) {
        parse_error(p, "Preopen.authorize requires an absolute guest alias of 2..255 bytes");
        free(decoded.data);
        return false;
    }
    value->relative_name = !guest && preopen_name(decoded.data, decoded.length, false);
    value->kind = VALUE_BYTES;
    if (!stream_storage(p, value, decoded.length)) {
        free(decoded.data);
        return false;
    }
    if (p->streams.unreachable) {
        free(decoded.data);
        next_token(p);
        return true;
    }
    Buffer *data = &p->streams.data;
    ++p->streams.segments;
    uleb(data, 0); /* active, memory 0 */
    wcm_i32(data, value->address);
    wcm_end(data);
    uleb(data, wcm_bytes_size(decoded.length));
    uint8_t header[WCM_HEADER_BYTES];
    kofun_wasm_write_u64_header(header, decoded.length);
    bytes(data, header, sizeof(header));
    if (decoded.length) bytes(data, decoded.data, decoded.length);
    free(decoded.data);
    next_token(p);
    return true;
}

static bool command_derive(Parser *p, int fd, StreamValue *value) {
    if (!p->functions[p->current].takes_root || p->block_nesting != 1) {
        parse_error(p, "command authorities require the outer scope of root-aware main");
        return false;
    }
    if (!expect(p, TOKEN_LEFT_PAREN, "expected authorize(edit root)") ||
        !expect_word(p, "edit", "expected authorize(edit root)") ||
        !expect_word(p, "root", "expected authorize(edit root)")) return false;
    if (p->streams.derived & (1u << fd)) {
        parse_error(p, "a command authority can only be derived once");
        return false;
    }
    if (fd == COMMAND_PREOPEN &&
        (!expect(p, TOKEN_COMMA, "expected a preopen guest alias") ||
         !stream_literal(p, value, true))) return false;
    p->streams.derived |= 1u << fd;
    value->kind = VALUE_HANDLE;
    value->descriptor = (uint32_t)fd;
    return true;
}

static bool stream_transfer(Parser *p, int fd, size_t line, StreamValue *value) {
    if (!expect_word(p, fd ? "write" : "read", "unsupported standard stream operation") ||
        !expect(p, TOKEN_LEFT_PAREN, "expected stream arguments") ||
        !expect_word(p, "edit", "stream operation requires edit on its handle") ||
        command_handle(p, fd) < 0 ||
        !expect(p, TOKEN_COMMA, "expected a byte bound or Bytes")) return false;
    static const char *const missing[] = {
        "Stdin.read requires the stdin manifest grant",
        "Stdout.write requires the stdout manifest grant",
        "Stderr.write requires the stderr manifest grant"
    };
    if (!command_use(p, fd, line, missing[fd])) return false;
    if (fd == 0) {
        if (p->token.kind != TOKEN_INTEGER || p->token.magnitude > STREAM_LIMIT) {
            parse_error(p, "Stdin.read requires a literal byte bound in 0..65536");
            return false;
        }
        if (!stream_storage(p, value, (size_t)p->token.magnitude)) return false;
        next_token(p);
        value->kind = VALUE_READ_RESULT;
    } else {
        int slot = stream_local(p, VALUE_BYTES, "stream write requires Bytes");
        if (slot < 0) return false;
        *value = p->bindings[slot].stream;
        value->kind = VALUE_WRITE_RESULT;
    }
    value->descriptor = (uint32_t)fd;
    return true;
}

/* A clock reading has its own aligned u64 out slot. Pending Results may
 * be matched in any order, including after another call on the same handle. */
static bool parse_clock_random(Parser *p, int authority, size_t line,
                               Statement *step, StreamValue *value) {
    bool clock = authority == COMMAND_CLOCK;
    if (!expect_word(p, clock ? "now" : "fill", "unsupported command operation") ||
        !expect(p, TOKEN_LEFT_PAREN, "expected command arguments") ||
        !expect_word(p, "edit", "command operation requires edit on its authority") ||
        command_handle(p, authority) < 0 ||
        !command_use(p, authority, line, clock
            ? "MonotonicClock.now requires the monotonic-clock manifest grant"
            : "Random.fill requires the random manifest grant")) return false;
    if (clock) {
        step->clock_id = 1;
        if (consume(p, TOKEN_COMMA)) {
            if (p->token.kind != TOKEN_INTEGER || p->token.magnitude > UINT32_MAX) {
                parse_error(p, "expected a u32 clock ID literal");
                return false;
            }
            step->clock_id = (uint32_t)p->token.magnitude;
            next_token(p);
            if (!expect(p, TOKEN_COMMA, "expected a clock precision")) return false;
            if (p->token.kind != TOKEN_INTEGER || p->token.magnitude > INT64_MAX) {
                parse_error(p, "expected a nonnegative Int precision literal in nanoseconds");
                return false;
            }
            step->precision = (int64_t)p->token.magnitude;
            next_token(p);
        }
        if (!stream_storage(p, value, 0)) return false;
        step->kind = STATEMENT_CLOCK;
        value->kind = VALUE_CLOCK_RESULT;
    } else {
        if (!expect(p, TOKEN_COMMA, "expected a byte count")) return false;
        if (p->token.kind != TOKEN_INTEGER || p->token.magnitude > RANDOM_LIMIT) {
            parse_error(p, "Random.fill requires a literal byte count in 0..131072");
            return false;
        }
        if (!stream_storage(p, value, (size_t)p->token.magnitude)) return false;
        next_token(p);
        step->kind = STATEMENT_RANDOM;
        value->kind = VALUE_RANDOM_RESULT;
    }
    step->stream = *value;
    return true;
}

static int parse_command_binding(Parser *p, const char *name, size_t length) {
    int fd = command_authority(p);
    bool is_bytes = token_is(p, "Bytes");
    ValueKind error = token_is(p, "ClockError") ? VALUE_CLOCK_ERROR :
                      token_is(p, "RandomError") ? VALUE_RANDOM_ERROR : VALUE_IO_ERROR;
    size_t line = p->token.line;
    if (!command_operation(p)) return -1;
    Statement step = {.kind = STATEMENT_STREAM_LOCAL, .next = -1};
    StreamValue value = {0};
    if (fd >= 0) {
        if (consume_word(p, "authorize")) {
            if (!command_derive(p, fd, &value)) return -1;
        } else if (fd == COMMAND_PREOPEN) {
            if (!parse_preopen(p, line, &step, &value)) return -1;
        } else if (fd == COMMAND_EXIT) {
            parse_error(p, "Exit.exit terminates the command and cannot be bound");
            return -1;
        } else if (fd == COMMAND_CLOCK || fd == COMMAND_RANDOM) {
            if (!parse_clock_random(p, fd, line, &step, &value)) return -1;
        } else {
            if (!stream_transfer(p, fd, line, &value)) return -1;
            step.kind = STATEMENT_TRANSFER;
            step.stream = value;
        }
    } else if (is_bytes && consume_word(p, "from_utf8")) {
        if (!expect(p, TOKEN_LEFT_PAREN, "expected Bytes.from_utf8 literal") ||
            !stream_literal(p, &value, false)) return -1;
    } else {
        bool kind = !is_bytes && error != VALUE_RANDOM_ERROR && token_is(p, "kind");
        const char *method = is_bytes ? "length" : kind ? "kind" : "errno";
        if (!expect_word(p, method, "unsupported command value operation") ||
            !expect(p, TOKEN_LEFT_PAREN, "expected command value argument")) return -1;
        const char *message = is_bytes ? "expected Bytes" :
                              error == VALUE_CLOCK_ERROR ? "expected ClockError" :
                              error == VALUE_RANDOM_ERROR ? "expected RandomError" : "expected IoError";
        int slot = stream_local(p, is_bytes ? VALUE_BYTES : error, message);
        if (slot < 0) return -1;
        step.kind = is_bytes ? STATEMENT_BYTE_LENGTH : kind ? STATEMENT_ERROR_KIND : STATEMENT_ERRNO;
        step.stream = p->bindings[slot].stream;
    }
    if (!expect(p, TOKEN_RIGHT_PAREN, "expected end of command operation")) return -1;
    /* Keep the file shape for the ownership checks even in a dead block. */
    if (p->streams.unreachable) {
        if (step.kind == STATEMENT_FILE_OPEN || step.kind == STATEMENT_FILE_READ)
            step.stream.address = 0;
        else step.kind = STATEMENT_STREAM_LOCAL;
    }
    step.binding = commit_binding(p, name, length);
    p->bindings[step.binding].stream = value;
    return add_statement(p, step);
}

static int parse_command_action(Parser *p) {
    int fd = command_authority(p);
    size_t line = p->token.line;
    if (!command_operation(p)) return -1;
    if (fd == COMMAND_EXIT && consume_word(p, "exit")) {
        if (!command_results_consumed(p, 0) ||
            !expect(p, TOKEN_LEFT_PAREN, "expected Exit.exit(take authority, status)") ||
            !expect_word(p, "take", "Exit.exit consumes the exit authority") ||
            command_handle(p, fd) < 0 ||
            !expect(p, TOKEN_COMMA, "expected an exit status")) return -1;
        int status = parse_expression(p);
        if (status < 0 || !expect(p, TOKEN_RIGHT_PAREN, "expected end of Exit.exit") ||
            !command_status(p, status, line, true)) return -1;
        /* Only this path consumes the handle. It has no successor. */
        return add_statement(p, (Statement){
            .kind = STATEMENT_EXIT, .expression = p->streams.unreachable ? -1 : status,
            .terminates = true, .next = -1
        });
    }
    if (fd < 0 || p->block_nesting != 1) {
        parse_error(p, "release requires an outer-scope command authority");
        return -1;
    }
    if (!expect_word(p, "release", "bind the Result of the command operation") ||
        !expect(p, TOKEN_LEFT_PAREN, "expected release(take handle)") ||
        !expect_word(p, "take", "expected release(take handle)")) return -1;
    int slot = command_handle(p, fd);
    if (slot < 0 || !expect(p, TOKEN_RIGHT_PAREN, "expected end of release")) return -1;
    p->bindings[slot].stream.kind = VALUE_CONSUMED;
    return add_statement(p, (Statement){.kind = STATEMENT_STREAM_LOCAL, .next = -1});
}

static bool command_result(ValueKind kind) {
    return kind == VALUE_READ_RESULT || kind == VALUE_WRITE_RESULT ||
           kind == VALUE_CLOCK_RESULT || kind == VALUE_RANDOM_RESULT ||
           kind == VALUE_OPEN_RESULT;
}

static bool command_results_consumed(Parser *p, size_t scope) {
    for (size_t i = scope; i < p->binding_count; ++i) {
        if (command_result(p->bindings[i].stream.kind)) {
            parse_error(p, "command Result requires an exhaustive match take before leaving scope");
            return false;
        }
    }
    return true;
}

static int parse_command_match(Parser *p) {
    if (!expect_word(p, "take", "expected match take on a command Result")) return -1;
    int slot = find_binding(p, p->token.start, p->token.length);
    if (slot < 0 || !command_result(p->bindings[slot].stream.kind) ||
        p->bindings[slot].depth != p->block_nesting) {
        parse_error(p, "expected an unconsumed command Result in this block");
        return -1;
    }
    StreamValue result = p->bindings[slot].stream;
    p->bindings[slot].stream.kind = VALUE_CONSUMED;
    next_token(p);
    if (!expect(p, TOKEN_LEFT_BRACE, "expected command Result arms")) return -1;
    Statement step = {.kind = STATEMENT_RESULT, .binding = slot, .next = -1,
                      .clock_payload = -1, .stream = result};
    bool ok_seen = false, err_seen = false;
    for (int i = 0; i < 2; ++i) {
        bool ok = token_is(p, "Ok");
        if (ok ? ok_seen : (err_seen || !token_is(p, "Err"))) {
            parse_error(p, "command Result requires one Ok and one Err arm");
            return -1;
        }
        if (ok) ok_seen = true; else err_seen = true;
        next_token(p);
        if (!expect(p, TOKEN_LEFT_PAREN, "expected a command Result payload")) return -1;
        size_t scope = p->binding_count;
        if (ok && result.kind == VALUE_OPEN_RESULT && token_is(p, "_")) {
            parse_error(p, "the Ok arm must bind the opened File");
            return -1;
        }
        if (!token_is(p, "_")) {
            if (ok && result.kind == VALUE_WRITE_RESULT) {
                parse_error(p, "match a Unit write result with Ok(_)");
                return -1;
            }
            if (p->token.kind != TOKEN_IDENTIFIER) {
                parse_error(p, "expected a payload binding or _");
                return -1;
            }
            if (!check_new_binding(p, p->token.start, p->token.length, "duplicate payload binding"))
                return -1;
            int bound = commit_binding(p, p->token.start, p->token.length);
            StreamValue payload = result;
            if (result.kind == VALUE_OPEN_RESULT) {
                payload.kind = ok ? VALUE_FILE : VALUE_IO_ERROR;
            } else if (result.kind == VALUE_CLOCK_RESULT) {
                payload.kind = ok ? VALUE_INT : VALUE_CLOCK_ERROR;
                if (ok && !p->streams.unreachable) step.clock_payload = bound;
            } else if (result.kind == VALUE_RANDOM_RESULT) {
                payload.kind = ok ? VALUE_BYTES : VALUE_RANDOM_ERROR;
            } else {
                payload.kind = ok ? VALUE_BYTES : VALUE_IO_ERROR;
            }
            payload.result_slot = (uint32_t)slot;
            p->bindings[bound].stream = payload;
        }
        next_token(p);
        if (!expect(p, TOKEN_RIGHT_PAREN, "expected end of command Result pattern") ||
            !expect(p, TOKEN_FAT_ARROW, "expected => after command Result pattern") ||
            !parse_block(p, ok ? &step.body : &step.alternative)) return -1;
        if (ok && result.kind == VALUE_OPEN_RESULT &&
            (step.body < 0 || p->statements[step.body].kind != STATEMENT_FILE_READ ||
             p->statements[step.body].stream.result_slot != (uint32_t)slot)) {
            parse_error(p, "the Ok arm must begin with Preopen.read(take file, bound)");
            return -1;
        }
        p->binding_count = scope;
        if (i == 0 && !expect(p, TOKEN_COMMA, "expected comma between command Result arms")) return -1;
    }
    consume(p, TOKEN_COMMA);
    if (!expect(p, TOKEN_RIGHT_BRACE, "expected end of command Result match")) return -1;
    step.terminates = block_ends_with_return(p, step.body) &&
                      block_ends_with_return(p, step.alternative);
    return add_statement(p, step);
}

/* Preview 1 fd_read/fd_write share the four-argument signature. The
 * private adapter takes (descriptor, object, static capacity) and returns
 * Ok (0), Host (1..65535), or WriteZero. These tags never alias Bytes. */
static void stream_min(Buffer *b, uint32_t local, uint32_t limit) {
    wcm_get(b, local);
    wcm_i32(b, limit);
    byte(b, OP_I32_GT_U);
    wcm_if(b);
    wcm_i32(b, limit);
    wcm_set(b, local);
    wcm_end(b);
}

/* Validate the entire aligned extent in i64 before forming a pointer.
 * A clock out slot is one fixed u64. Bytes add their runtime capacity. */
static void command_extent(Buffer *b, const Parser *p, uint32_t ref,
                           int capacity, uint32_t limit) {
    wcm_get(b, ref);
    wcm_i32(b, STREAM_STORAGE);
    byte(b, WCM_OP_I32_LT_U);
    wcm_trap_if(b);
    wcm_get(b, ref);
    wcm_i32(b, WCM_OBJECT_ALIGN - 1);
    byte(b, OP_I32_AND);
    wcm_trap_if(b);
    if (capacity >= 0) {
        wcm_get(b, (uint32_t)capacity);
        wcm_i32(b, limit);
        byte(b, OP_I32_GT_U);
        wcm_trap_if(b);
    }
    wcm_get(b, ref);
    wcm_extend_u(b);
    wcm_i64(b, WCM_HEADER_BYTES);
    byte(b, OP_I64_ADD);
    if (capacity >= 0) {
        wcm_get(b, (uint32_t)capacity);
        wcm_extend_u(b);
        byte(b, OP_I64_ADD);
    }
    wcm_i64(b, p->streams.end);
    byte(b, WCM_OP_I64_GT_U);
    wcm_trap_if(b);
}

/* Clear the length as well as the requested byte range. A failed call
 * cannot publish a partial result or retain the preceding invocation's data. */
static void command_clear_bytes(Buffer *b, uint32_t ref, uint32_t length, uint32_t cursor) {
    wcm_get(b, ref);
    wcm_i64(b, 0);
    wcm_memory(b, WCM_OP_I64_STORE, 3, 0);
    wcm_i32(b, 0);
    wcm_set(b, cursor);
    wcm_block(b);
    wcm_loop(b);
    wcm_get(b, cursor);
    wcm_get(b, length);
    byte(b, WCM_OP_I32_GE_U);
    wcm_br_if(b, 1);
    wcm_get(b, ref);
    wcm_get(b, cursor);
    byte(b, OP_I32_ADD);
    wcm_i32(b, 0);
    wcm_memory(b, WCM_OP_I32_STORE8, 0, WCM_HEADER_BYTES);
    wcm_get(b, cursor);
    wcm_i32(b, 1);
    byte(b, OP_I32_ADD);
    wcm_set(b, cursor);
    wcm_br(b, 0);
    wcm_end(b);
    wcm_end(b);
}

static void command_errno(Buffer *b, uint32_t result) {
    wcm_tee(b, result);
    wcm_i32(b, UINT16_MAX);
    byte(b, OP_I32_GT_U);
    wcm_trap_if(b);
}

static Buffer stream_body(const Parser *p, bool reading, uint32_t import) {
    enum { FD, REF, CAPACITY, LENGTH, DONE, CURSOR, REQUEST, FIRST, COUNT, STATUS, N, SLOTS };
    Buffer body = {0};
    Buffer *b = &body;
    wcm_locals(b, SLOTS - 3, 0);
    /* Authorize the descriptor separately even when both outputs share
     * fd_write. Only the streams used in this command are reachable. */
    bool files = command_uses(p, HOST_PATH_OPEN);
    if (reading && files) {
        /* A preopen grant cannot authorize stdin. Only the exact open
         * result can be used for a file transfer. */
        wcm_get(b, FD);
        wcm_if(b);
        wcm_get(b, FD);
        wcm_i32(b, 4);
        byte(b, WCM_OP_I32_LT_U);
        wcm_trap_if(b);
        wcm_get(b, FD);
        wcm_i32(b, p->streams.preopen_scratch);
        wcm_memory(b, WCM_OP_I32_LOAD, 2, 0);
        byte(b, OP_I32_NE);
        wcm_trap_if(b);
        byte(b, OP_ELSE);
        if (!(p->streams.used & 1u)) byte(b, OP_UNREACHABLE);
        wcm_get(b, CAPACITY);
        wcm_i32(b, STREAM_LIMIT);
        byte(b, OP_I32_GT_U);
        wcm_trap_if(b);
        wcm_end(b);
    } else if (reading) {
        wcm_get(b, FD);
        wcm_trap_if(b);
    } else {
        for (int fd = 1; fd <= 2; ++fd) {
            if (p->streams.used & (1u << fd)) {
                wcm_get(b, FD);
                wcm_i32(b, fd);
                byte(b, OP_I32_NE);
            } else {
                wcm_i32(b, 1);
            }
        }
        byte(b, OP_I32_AND);
        wcm_trap_if(b);
    }

    uint32_t limit = STREAM_LIMIT;
    if (reading && files) ++limit;
    if (!reading && command_uses(p, HOST_RANDOM)) limit = RANDOM_LIMIT;
    command_extent(b, p, REF, CAPACITY, limit);
    if (reading) {
        wcm_get(b, REF);
        wcm_i64(b, 0);
        wcm_memory(b, WCM_OP_I64_STORE, 3, 0);
        wcm_get(b, CAPACITY);
    } else {
        wcm_get(b, REF);
        wcm_memory(b, WCM_OP_I64_LOAD, 3, 0);
        wcm_get(b, CAPACITY);
        wcm_extend_u(b);
        byte(b, WCM_OP_I64_GT_U);
        wcm_trap_if(b);
        wcm_get(b, REF);
        wcm_memory(b, WCM_OP_I32_LOAD, 2, 0);
    }
    wcm_set(b, LENGTH);

    wcm_block(b);
    wcm_loop(b);
    wcm_get(b, LENGTH);
    wcm_get(b, DONE);
    byte(b, OP_I32_SUB);
    wcm_tee(b, REQUEST);
    byte(b, OP_I32_EQZ);
    wcm_br_if(b, 1);
    stream_min(b, REQUEST, 2 * STREAM_CHUNK);
    wcm_get(b, REQUEST);
    wcm_set(b, FIRST);
    stream_min(b, FIRST, STREAM_CHUNK);
    wcm_get(b, REF);
    wcm_i32(b, WCM_HEADER_BYTES);
    byte(b, OP_I32_ADD);
    wcm_get(b, DONE);
    byte(b, OP_I32_ADD);
    wcm_set(b, CURSOR);

    /* Regenerate the table from actual progress, including partial transfers
     * in the middle of either vector. No guest loads from a previous table. */
    wcm_i32(b, WCM_ARENA_BASE);
    wcm_i32(b, 1);
    wcm_get(b, REQUEST);
    wcm_get(b, FIRST);
    byte(b, OP_I32_NE);
    byte(b, OP_I32_ADD);
    wcm_tee(b, COUNT);
    wcm_extend_u(b);
    wcm_memory(b, WCM_OP_I64_STORE, 3, 0);
    wcm_i32(b, STREAM_IOVECS);
    wcm_get(b, CURSOR);
    wcm_memory(b, WCM_OP_I32_STORE, 2, WCM_IOVEC_BUF_OFFSET);
    wcm_i32(b, STREAM_IOVECS);
    wcm_get(b, FIRST);
    wcm_memory(b, WCM_OP_I32_STORE, 2, WCM_IOVEC_LEN_OFFSET);
    wcm_i32(b, STREAM_IOVECS + WCM_IOVEC_STRIDE);
    wcm_get(b, CURSOR);
    wcm_get(b, FIRST);
    byte(b, OP_I32_ADD);
    wcm_memory(b, WCM_OP_I32_STORE, 2, WCM_IOVEC_BUF_OFFSET);
    wcm_i32(b, STREAM_IOVECS + WCM_IOVEC_STRIDE);
    wcm_get(b, REQUEST);
    wcm_get(b, FIRST);
    byte(b, OP_I32_SUB);
    wcm_memory(b, WCM_OP_I32_STORE, 2, WCM_IOVEC_LEN_OFFSET);

    /* A successful provider must initialize the count on every call. */
    wcm_i32(b, STREAM_COUNT);
    wcm_i32(b, -1);
    wcm_memory(b, WCM_OP_I32_STORE, 2, 0);
    wcm_get(b, FD);
    wcm_i32(b, STREAM_IOVECS);
    wcm_get(b, COUNT);
    wcm_i32(b, STREAM_COUNT);
    instruction_index(b, OP_CALL, import);
    command_errno(b, STATUS);
    wcm_get(b, STATUS);
    wcm_if(b);
    wcm_return_local(b, STATUS);
    wcm_end(b);

    wcm_i32(b, STREAM_COUNT);
    wcm_memory(b, WCM_OP_I32_LOAD, 2, 0);
    wcm_tee(b, N);
    wcm_get(b, REQUEST);
    byte(b, OP_I32_GT_U);
    wcm_trap_if(b);
    wcm_get(b, N);
    byte(b, OP_I32_EQZ);
    if (reading) {
        wcm_br_if(b, 1); /* EOF */
    } else {
        wcm_if(b);
        wcm_i32(b, STREAM_WRITE_ZERO);
        byte(b, OP_RETURN);
        wcm_end(b);
    }
    wcm_get(b, DONE);
    wcm_get(b, N);
    byte(b, OP_I32_ADD);
    wcm_set(b, DONE);
    wcm_br(b, 0);
    wcm_end(b);
    wcm_end(b);
    if (reading) {
        wcm_get(b, REF);
        wcm_get(b, DONE);
        wcm_extend_u(b);
        wcm_memory(b, WCM_OP_I64_STORE, 3, 0);
    }
    wcm_i32(b, 0);
    wcm_end(b);
    return body;
}

static void command_import(Buffer *imports, const char *field, uint32_t type) {
    wasm_string(imports, "wasi_snapshot_preview1");
    wasm_string(imports, field);
    byte(imports, 0);
    uleb(imports, type);
}

static void emit_command_statement(const Emitter *emitter, const Statement *step, Buffer *body) {
    const Parser *p = emitter->parser;
    const StreamValue *value = &step->stream;
    switch (step->kind) {
    case STATEMENT_STREAM_LOCAL:
        return; /* checked handle, release or constant data */
    case STATEMENT_FILE_OPEN:
    case STATEMENT_FILE_READ:
        emit_preopen(p, step, body);
        return;
    case STATEMENT_TRANSFER: {
        HostField field = value->descriptor == 0 ? HOST_READ : HOST_WRITE;
        wcm_i32(body, value->descriptor);
        wcm_i32(body, value->address);
        wcm_i32(body, value->capacity);
        instruction_index(body, OP_CALL, command_adapter(p, field));
        wcm_extend_u(body);
        wcm_set(body, (uint32_t)step->binding);
        return;
    }
    case STATEMENT_CLOCK:
        wcm_i32(body, (int32_t)step->clock_id);
        wcm_i64(body, step->precision);
        wcm_i32(body, value->address);
        instruction_index(body, OP_CALL, command_adapter(p, HOST_CLOCK));
        wcm_extend_u(body);
        wcm_set(body, (uint32_t)step->binding);
        return;
    case STATEMENT_RANDOM:
        wcm_i32(body, value->address);
        wcm_i32(body, value->capacity);
        instruction_index(body, OP_CALL, command_adapter(p, HOST_RANDOM));
        wcm_extend_u(body);
        wcm_set(body, (uint32_t)step->binding);
        return;
    case STATEMENT_EXIT:
        if (step->expression < 0) {
            byte(body, OP_UNREACHABLE);
        } else {
            emit_expression(emitter, step->expression, body);
            emit_command_exit(body, p, node_local(emitter, step->expression));
        }
        return;
    case STATEMENT_RESULT:
        wcm_get(body, (uint32_t)step->binding);
        byte(body, OP_I64_EQZ);
        wcm_if(body);
        if (step->clock_payload >= 0) {
            wcm_i32(body, value->address);
            wcm_memory(body, WCM_OP_I64_LOAD, 3, 0);
            wcm_set(body, (uint32_t)step->clock_payload);
        }
        emit_statements(emitter, step->body, body);
        byte(body, OP_ELSE);
        emit_statements(emitter, step->alternative, body);
        wcm_end(body);
        if (step->terminates) byte(body, OP_UNREACHABLE);
        return;
    case STATEMENT_BYTE_LENGTH:
        wcm_i32(body, value->address);
        wcm_memory(body, WCM_OP_I64_LOAD, 3, 0);
        wcm_set(body, (uint32_t)step->binding);
        return;
    case STATEMENT_ERROR_KIND:
        /* The low 16 bits hold the provider errno. Upper bits select
         * the error variant for this Result. */
        wcm_get(body, value->result_slot);
        wcm_i64(body, 16);
        byte(body, WCM_OP_I64_SHR_U);
        wcm_i64(body, 1);
        byte(body, OP_I64_ADD);
        wcm_set(body, (uint32_t)step->binding);
        return;
    case STATEMENT_ERRNO:
        /* Only Err exposes this projection. Zero means a non-host error. */
        wcm_get(body, value->result_slot);
        wcm_i64(body, UINT16_MAX);
        byte(body, OP_I64_AND);
        wcm_set(body, (uint32_t)step->binding);
        return;
    default:
        fatal("unknown command statement");
    }
}
