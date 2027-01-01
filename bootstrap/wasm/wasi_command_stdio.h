/* #1299. Command-only checked operations. The root slot never crosses a
 * host call. A handle is a compiler-owned choice of stream, not an Int.
 * There are no loops or recursive calls to main in this source profile.
 * Each byte object therefore needs at most one slice per invocation. */
enum {
    STREAM_LIMIT = 65536,
    STREAM_CHUNK = 1024,
    STREAM_IOVECS = WCM_ARENA_BASE + WCM_HEADER_BYTES,
    STREAM_COUNT = STREAM_IOVECS + 2 * WCM_IOVEC_STRIDE,
    STREAM_STORAGE = STREAM_COUNT + WCM_OBJECT_ALIGN,
    STREAM_WRITE_ZERO = 65536
};

static int stream_descriptor(const Parser *p) {
    if (token_is(p, "Stdin")) return 0;
    if (token_is(p, "Stdout")) return 1;
    if (token_is(p, "Stderr")) return 2;
    return -1;
}

static bool stream_qualifier(const Parser *p) {
    if (!p->wasi_command ||
        (stream_descriptor(p) < 0 && !token_is(p, "Bytes") && !token_is(p, "IoError")))
        return false;
    size_t dot = skip_trivia(p, p->cursor, NULL);
    return dot < p->length && p->source[dot] == '.';
}

static bool stream_operation(Parser *p) {
    if (find_binding(p, p->token.start, p->token.length) >= 0) {
        parse_error(p, "a shadowed name cannot select a command stream operation");
        return false;
    }
    next_token(p);
    return expect(p, TOKEN_DOT, "expected a command stream operation");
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

static int stream_handle(Parser *p, int fd) {
    int slot = stream_local(p, VALUE_HANDLE, "expected a live standard stream handle");
    if (slot < 0) return -1;
    if (p->bindings[slot].stream.descriptor != (uint32_t)fd) {
        parse_error(p, "wrong standard stream handle for this operation");
        return -1;
    }
    return slot;
}

/* Same 8-byte count prefix and alignment as the command allocator. Check
 * before narrowing. The reserved prefix holds two iovecs and the out count. */
static bool stream_storage(Parser *p, StreamValue *value, size_t size) {
    CommandStreams *io = &p->streams;
    if (size > STREAM_LIMIT) {
        parse_error(p, "command byte length exceeds 65536");
        return false;
    }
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

static bool stream_literal(Parser *p, StreamValue *value) {
    if (p->token.kind != TOKEN_TEXT) {
        parse_error(p, "Bytes.from_utf8 requires a Text literal");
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

static bool stream_derive(Parser *p, int fd, StreamValue *value) {
    if (!p->functions[p->current].takes_root || p->block_nesting != 1) {
        parse_error(p, "standard streams require the outer scope of root-aware main");
        return false;
    }
    if (!expect(p, TOKEN_LEFT_PAREN, "expected authorize(edit root)") ||
        !expect_word(p, "edit", "expected authorize(edit root)") ||
        !expect_word(p, "root", "expected authorize(edit root)")) return false;
    if (p->streams.derived & (1u << fd)) {
        parse_error(p, "a standard stream can only be derived once");
        return false;
    }
    p->streams.derived |= 1u << fd;
    value->kind = VALUE_HANDLE;
    value->descriptor = (uint32_t)fd;
    return true;
}

static bool stream_transfer(Parser *p, int fd, size_t line, StreamValue *value) {
    if (!expect_word(p, fd ? "write" : "read", "unsupported standard stream operation") ||
        !expect(p, TOKEN_LEFT_PAREN, "expected stream arguments") ||
        !expect_word(p, "edit", "stream operation requires edit on its handle") ||
        stream_handle(p, fd) < 0 ||
        !expect(p, TOKEN_COMMA, "expected a byte bound or Bytes")) return false;
    if (!p->streams.unreachable && !(p->streams.grants & (1u << fd))) {
        static const char *const missing[] = {
            "Stdin.read requires the stdin manifest grant",
            "Stdout.write requires the stdout manifest grant",
            "Stderr.write requires the stderr manifest grant"
        };
        parse_error_at(p, missing[fd], line);
        return false;
    }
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
    if (!p->streams.unreachable) p->streams.used |= 1u << fd;
    return true;
}

static int parse_stream_binding(Parser *p, const char *name, size_t length) {
    int fd = stream_descriptor(p);
    bool is_bytes = token_is(p, "Bytes");
    size_t line = p->token.line;
    if (!stream_operation(p)) return -1;
    Statement step = {.kind = STATEMENT_STREAM_LOCAL, .next = -1};
    StreamValue value = {0};
    if (fd >= 0) {
        if (consume_word(p, "authorize")) {
            if (!stream_derive(p, fd, &value)) return -1;
        } else {
            if (!stream_transfer(p, fd, line, &value)) return -1;
            step.kind = STATEMENT_TRANSFER;
            step.stream = value;
        }
    } else if (is_bytes && consume_word(p, "from_utf8")) {
        if (!expect(p, TOKEN_LEFT_PAREN, "expected Bytes.from_utf8 literal") ||
            !stream_literal(p, &value)) return -1;
    } else {
        if (!expect_word(p, is_bytes ? "length" : "errno", "unsupported command value operation") ||
            !expect(p, TOKEN_LEFT_PAREN, "expected command value argument")) return -1;
        int slot = stream_local(p, is_bytes ? VALUE_BYTES : VALUE_IO_ERROR,
                                is_bytes ? "expected Bytes" : "expected IoError");
        if (slot < 0) return -1;
        step.kind = is_bytes ? STATEMENT_BYTE_LENGTH : STATEMENT_ERRNO;
        step.stream = p->bindings[slot].stream;
    }
    if (!expect(p, TOKEN_RIGHT_PAREN, "expected end of command operation")) return -1;
    if (p->streams.unreachable) step.kind = STATEMENT_STREAM_LOCAL;
    step.binding = commit_binding(p, name, length);
    p->bindings[step.binding].stream = value;
    return add_statement(p, step);
}

static int parse_stream_release(Parser *p) {
    int fd = stream_descriptor(p);
    if (fd < 0 || p->block_nesting != 1) {
        parse_error(p, "release requires an outer-scope standard stream handle");
        return -1;
    }
    if (!stream_operation(p) ||
        !expect_word(p, "release", "bind the Result of the stream operation") ||
        !expect(p, TOKEN_LEFT_PAREN, "expected release(take handle)") ||
        !expect_word(p, "take", "expected release(take handle)")) return -1;
    int slot = stream_handle(p, fd);
    if (slot < 0 || !expect(p, TOKEN_RIGHT_PAREN, "expected end of release")) return -1;
    p->bindings[slot].stream.kind = VALUE_CONSUMED;
    return add_statement(p, (Statement){.kind = STATEMENT_STREAM_LOCAL, .next = -1});
}

static bool stream_result(ValueKind kind) {
    return kind == VALUE_READ_RESULT || kind == VALUE_WRITE_RESULT;
}

static bool stream_results_consumed(Parser *p, size_t scope) {
    for (size_t i = scope; i < p->binding_count; ++i) {
        if (stream_result(p->bindings[i].stream.kind)) {
            parse_error(p, "stream Result requires an exhaustive match take before leaving scope");
            return false;
        }
    }
    return true;
}

static int parse_stream_match(Parser *p) {
    if (!expect_word(p, "take", "expected match take on a stream Result")) return -1;
    int slot = find_binding(p, p->token.start, p->token.length);
    if (slot < 0 || !stream_result(p->bindings[slot].stream.kind) ||
        p->bindings[slot].depth != p->block_nesting) {
        parse_error(p, "expected an unconsumed stream Result in this block");
        return -1;
    }
    StreamValue result = p->bindings[slot].stream;
    p->bindings[slot].stream.kind = VALUE_CONSUMED;
    next_token(p);
    if (!expect(p, TOKEN_LEFT_BRACE, "expected stream Result arms")) return -1;
    Statement step = {.kind = STATEMENT_RESULT, .binding = slot, .next = -1};
    bool ok_seen = false, err_seen = false;
    for (int i = 0; i < 2; ++i) {
        bool ok = token_is(p, "Ok");
        if (ok ? ok_seen : (err_seen || !token_is(p, "Err"))) {
            parse_error(p, "stream Result requires one Ok and one Err arm");
            return -1;
        }
        if (ok) ok_seen = true; else err_seen = true;
        next_token(p);
        if (!expect(p, TOKEN_LEFT_PAREN, "expected a stream Result payload")) return -1;
        size_t scope = p->binding_count;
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
            payload.kind = ok ? VALUE_BYTES : VALUE_IO_ERROR;
            payload.result_slot = (uint32_t)slot;
            p->bindings[bound].stream = payload;
        }
        next_token(p);
        if (!expect(p, TOKEN_RIGHT_PAREN, "expected end of stream Result pattern") ||
            !expect(p, TOKEN_FAT_ARROW, "expected => after stream Result pattern") ||
            !parse_block(p, ok ? &step.body : &step.alternative)) return -1;
        p->binding_count = scope;
        if (i == 0 && !expect(p, TOKEN_COMMA, "expected comma between stream Result arms")) return -1;
    }
    consume(p, TOKEN_COMMA);
    if (!expect(p, TOKEN_RIGHT_BRACE, "expected end of stream Result match")) return -1;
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

static Buffer stream_body(const Parser *p, bool reading, uint32_t import) {
    enum { FD, REF, CAPACITY, LENGTH, DONE, CURSOR, REQUEST, FIRST, COUNT, STATUS, N, SLOTS };
    Buffer body = {0};
    Buffer *b = &body;
    wcm_locals(b, SLOTS - 3, 0);
    /* Authorize the descriptor separately even when both outputs share
     * fd_write. Only the streams used in this command are reachable. */
    if (reading) {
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

    /* Validate the entire extent in i64 before forming a pointer. The
     * aligned scratch block precedes all objects and is disjoint from them. */
    wcm_get(b, REF);
    wcm_i32(b, STREAM_STORAGE);
    byte(b, WCM_OP_I32_LT_U);
    wcm_trap_if(b);
    wcm_get(b, REF);
    wcm_i32(b, WCM_OBJECT_ALIGN - 1);
    byte(b, OP_I32_AND);
    wcm_trap_if(b);
    wcm_get(b, CAPACITY);
    wcm_i32(b, STREAM_LIMIT);
    byte(b, OP_I32_GT_U);
    wcm_trap_if(b);
    wcm_get(b, REF);
    wcm_extend_u(b);
    wcm_i64(b, WCM_HEADER_BYTES);
    byte(b, OP_I64_ADD);
    wcm_get(b, CAPACITY);
    wcm_extend_u(b);
    byte(b, OP_I64_ADD);
    wcm_i64(b, p->streams.end);
    byte(b, WCM_OP_I64_GT_U);
    wcm_trap_if(b);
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
    wcm_tee(b, STATUS);
    wcm_i32(b, UINT16_MAX);
    byte(b, OP_I32_GT_U);
    wcm_trap_if(b);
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

static void stream_import(Buffer *imports, const char *field, uint32_t type) {
    wasm_string(imports, "wasi_snapshot_preview1");
    wasm_string(imports, field);
    byte(imports, 0);
    uleb(imports, type);
}

static void emit_stream_statement(const Emitter *emitter, const Statement *step, Buffer *body) {
    const Parser *p = emitter->parser;
    const StreamValue *value = &step->stream;
    switch (step->kind) {
    case STATEMENT_STREAM_LOCAL:
        return; /* checked handle, release or constant data */
    case STATEMENT_TRANSFER: {
        uint32_t base = stream_import_count(p) + (uint32_t)p->function_count + 1;
        bool second = value->descriptor != 0 && (p->streams.used & 1u);
        wcm_i32(body, value->descriptor);
        wcm_i32(body, value->address);
        wcm_i32(body, value->capacity);
        instruction_index(body, OP_CALL, base + second);
        wcm_extend_u(body);
        wcm_set(body, (uint32_t)step->binding);
        return;
    }
    case STATEMENT_RESULT:
        wcm_get(body, (uint32_t)step->binding);
        byte(body, OP_I64_EQZ);
        wcm_if(body);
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
    case STATEMENT_ERRNO:
        /* Only Err exposes this projection. Zero here means WriteZero. */
        wcm_get(body, value->result_slot);
        wcm_i64(body, UINT16_MAX);
        byte(body, OP_I64_AND);
        wcm_set(body, (uint32_t)step->binding);
        return;
    default:
        fatal("unknown command stream statement");
    }
}
