// #1301. Drive the public compiler and the invocation-scoped Preview 1 host.
// Every observation of a read goes through the real command's _start.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
    executeReferenceCommand, GuestTrap, makeManifest, ReferenceHost, Refusal, validateModule,
} from "../../../spec/wasi-command-profile-v1/model.mjs";
import { PreopenHost } from "../../../tooling/wasi-command/preopen-host.mjs";
import { build, refuse as rejected } from "../wasi-command/program.mjs";

const grant = ["preopen-read"];
const echoGrants = [...grant, "stdout"];
const imports = ["fd_read", "fd_close", "fd_prestat_get", "fd_prestat_dir_name", "path_open"];
const echoImports = ["fd_read", "fd_write", ...imports.slice(1)];
const main = body => "fn main(take root: RootAuthority) -> Int {\n" + body + "\nreturn 0\n}\n";
const dir = 'let dir = Preopen.authorize(edit root, "/fixtures")\n';
const name = 'let name = Bytes.from_utf8("docs/data.bin")\n';
const open = "let opened = Preopen.open(edit dir, name)\n";
const output = "let output = Stdout.authorize(edit root)\n";
const read = bound => "let r = Preopen.read(take file, " + bound + ")\n";
const trap = "let fail = 1 // 0";
const send = "let sent = Stdout.write(edit output, data)\n" +
    "match take sent { Ok(_) => {}, Err(_) => { " + trap + " }, }";
const fail = (kind, errno) => "let k = IoError.kind(e) let n = IoError.errno(e)\n" +
    "if k != " + kind + " { " + trap + " } if n != " + errno + " { " + trap + " }";
const attempt = (bound, ok, readError = trap, openError = trap) =>
    open + "match take opened { Ok(file) => {\n" + read(bound) +
    "match take r { Ok(data) => { " + ok + " }, Err(e) => { " + readError + " }, }\n" +
    "}, Err(e) => { " + openError + " }, }\n";
const echo = bound => main(output + dir + name + attempt(bound, send));
const root = bytes => ({ guest: "/fixtures", files: { "docs/data.bin": bytes } });
const empty = Buffer.alloc(0);
const fixture = Buffer.from([0, 255, 128, 1, 10, 13, 0]);
const other = { guest: "/fixture", files: { "docs/data.bin": Buffer.from("wrong") } };
const success = (bytes = empty, code = 0) =>
    ({ kind: "exit", code, stdout_hex: bytes.toString("hex"), stderr_hex: "" });
const trapped = (category = "wasm") => ({ kind: "trap", category });

function invoke(program, preopens, expected, overrides = {}, options = {}) {
    const host = new PreopenHost({ manifest: program.manifest, preopens, ...options });
    const calls = [];
    for (const field of validateModule(program.bytes, program.manifest).imports) {
        const original = host[field].bind(host);
        host[field] = (...args) => {
            calls.push([field, ...args]);
            return overrides[field] ? overrides[field](host, original, ...args) : original(...args);
        };
    }
    assert.deepEqual(host.run(program.bytes), expected);
    assert.equal(host.memory, null);
    assert.deepEqual([...host.descriptors.values()].map(d => [d.kind, d.guest]),
        preopens.map(r => ["preopen", r.guest]));
    return { host, calls, fields: calls.map(c => c[0]), on: field => calls.filter(c => c[0] === field) };
}

const copy = build(echo(4096), echoGrants, echoImports);
const ordered = invoke(copy, [other, root(fixture)], success(fixture));
assert.deepEqual(ordered.fields, ["fd_prestat_get", "fd_prestat_dir_name",
    "fd_prestat_get", "fd_prestat_dir_name", "path_open", "fd_read", "fd_read", "fd_close", "fd_write"]);
assert.deepEqual(ordered.on("fd_prestat_get").map(c => c[1]), [3, 4]);
const [[, chosen, flags, , size, oflags, rights, inherit, fdflags]] = ordered.on("path_open");
assert.deepEqual([chosen, flags, size, oflags, rights, inherit, fdflags], [4, 0, 13, 0, 2n, 0n, 0]);
assert.deepEqual(ordered.on("fd_read").map(c => c[1]), [5, 5]);
assert.deepEqual(ordered.on("fd_close"), [["fd_close", 5]]);
assert.equal(invoke(copy, [root(fixture), other], success(fixture)).on("fd_prestat_get").length, 1);
assert.throws(() => ordered.host.run(copy.bytes), Refusal);
for (const forbidden of [process.cwd(), "/tmp/", "/home/", "/nix/store/"]) {
    assert(!copy.bytes.includes(Buffer.from(forbidden)));
}

const sized = n => Buffer.from(Array.from({ length: n }, (_, i) => i % 251));
for (const size of [0, 1, 1024, 2048, 4095, 4096]) {
    const bytes = sized(size);
    const { on } = invoke(copy, [root(bytes)], success(bytes));
    assert.equal(on("fd_close").length, 1);
}
const short = sized(4096);
let reads = 0;
invoke(copy, [root(short)], success(short), {
    fd_read(host, original, fd, ...args) {
        const file = host.descriptors.get(fd);
        const n = [1031, 3, 2047][reads++] ?? Infinity;
        file.bytes = short.subarray(0, file.offset + n);
        return original(fd, ...args);
    },
});
assert.equal(reads, 5);

// Preserve all bytes including hidden names and distinct Unicode spellings.
const unicode = echo(4096).replace("/fixtures", "/資料").replace("docs/data.bin", ".文/item:e\u0301");
invoke(build(unicode, echoGrants, echoImports), [
    { guest: "/資科", files: {} },
    { guest: "/資料", files: { ".文/item:é": empty, ".文/item:e\u0301": fixture } },
], success(fixture));
const last = Array.from({ length: 63 }, (_, i) => ({ guest: "/fixture" + i }));
const full = invoke(copy, [...last, root(fixture)], success(fixture));
assert.equal(full.on("fd_prestat_get").length, 64);
assert.deepEqual(full.on("fd_close"), [["fd_close", 67]]);
const exact = [...Array(15).fill("a".repeat(255)), "a".repeat(254), "b"].join("/");
const literal = echo(8).replace("docs/data.bin", exact);
invoke(build(literal, echoGrants, echoImports), [{ guest: "/fixtures", files: { [exact]: fixture } }], success(fixture));
const repeat = main(output + dir + name + attempt(9, send) +
    attempt(9, send).replaceAll("opened", "second") + "Preopen.release(take dir)");
assert.deepEqual(invoke(build(repeat, echoGrants, echoImports), [root(fixture)],
    success(Buffer.concat([fixture, fixture]))).on("fd_close"), [["fd_close", 4], ["fd_close", 5]]);
console.log("PASS: ordered guest aliases, byte-exact names, FD_READ, sequential reads and close order");

const limited = n => build(main(output + dir + name + attempt(n, send, fail(4, 0))), echoGrants, echoImports);
for (const n of [0, 65536]) {
    const program = limited(n);
    const bytes = sized(n);
    invoke(program, [root(bytes)], success(bytes));
    const overflow = invoke(program, [root(sized(n + 1))], success());
    assert.equal(overflow.on("fd_write").length, 0);
    assert.deepEqual(overflow.on("fd_close"), [["fd_close", 4]]);
}
const failedOpen = (kind, errno) => build(main(dir + name + attempt(1, trap, trap, fail(kind, errno))), grant, imports);
const missing = failedOpen(3, 0);
for (const preopens of [[], [other], [...last, other]]) {
    const result = invoke(missing, preopens, success());
    assert.equal(result.on("fd_prestat_get").length, Math.min(preopens.length + 1, 64));
    assert.deepEqual(result.on("path_open"), []);
    assert.deepEqual(result.on("fd_close"), []);
}
invoke(failedOpen(6, 44), [{ guest: "/fixtures" }], success());
invoke(failedOpen(6, 31), [{ guest: "/fixtures", files: { "docs/data.bin/child": fixture } }], success());
const discovery = failedOpen(5, 29);
for (const field of ["fd_prestat_get", "fd_prestat_dir_name"]) {
    const result = invoke(discovery, [root(fixture)], success(), { [field]: () => 29 });
    assert.deepEqual(result.on("path_open"), []);
}
const denied = invoke(failedOpen(6, 76), [root(fixture)], success(), { path_open: () => 76 });
assert.deepEqual(denied.on("fd_read"), []);
assert.deepEqual(denied.on("fd_close"), []);
const failure = (kind, errno) => build(main(dir + name + attempt(4096, trap, fail(kind, errno))), grant, imports);
const failedRead = failure(7, 29);
for (const closeError of [false, true]) {
    let data;
    const partial = invoke(failedRead, [root(short)], success(), {
        fd_read(host, original, fd, ptr, ...rest) {
            if (data) return 29;
            const body = host.view().getUint32(ptr, true);
            data = new Uint8Array(host.memory.buffer, body - 8, 4097 + 8);
            return original(fd, ptr, ...rest);
        },
        fd_close(host, original, fd) {
            assert(data.some(Boolean));
            return closeError ? 5 : original(fd);
        },
    });
    assert.deepEqual(partial.on("fd_close"), [["fd_close", 4]]);
    assert(data.every(byte => byte === 0));
}
const failedClose = invoke(failure(8, 65535), [root(fixture)], success(), { fd_close: () => 65535 });
assert.deepEqual(failedClose.on("fd_close"), [["fd_close", 4]]);
console.log("PASS: typed discovery, open, read, size and close failures, zero through 65536 bytes");

// A malformed successful response is a trap. No stale name, out count or
// returned fd may be reused, and a trap never produces an ordinary exit.
for (const mutate of [
    () => 0,
    (h, _, fd, p) => (h.writeU32(p + 4, 9), 0),
    (h, _, fd, p) => (h.writeU32(p, 0), 0),
    ...[0, 1, 256, 0xffffffff].map(n => (h, get, fd, p) => {
        get(fd, p);
        h.writeU32(p + 4, n);
        return 0;
    }),
    (h, get, fd, p) => (get(fd, p), h.writeU32(p, 1), 0),
    () => 65536,
]) {
    const result = invoke(copy, [root(fixture)], trapped(), { fd_prestat_get: mutate });
    assert.deepEqual(result.fields, ["fd_prestat_get"]);
}
// Test malformed name bytes against the guest itself, independently of
// the invocation adapter's cross-check against the original guest name.
function rawHost(preopens) {
    const host = new ReferenceHost({ manifest: copy.manifest, preopens });
    const wasi = Object.fromEntries(echoImports.map(name => [name, (...args) => host[name](...args)]));
    const { memory, _start } = new WebAssembly.Instance(copy.module, { wasi_snapshot_preview1: wasi }).exports;
    host.setMemory(memory);
    return { host, start: _start };
}

const stale = { guest: "/fixturEs", files: {} };
for (const bytes of [empty, Buffer.from("/f"), Buffer.from("!fixtures"),
    Buffer.from("/fi\0tures"), Buffer.from([47, 0xc0, 0x81, 1, 2, 3, 4, 5, 6])]) {
    const { host, start } = rawHost([stale, root(fixture)]);
    const get = host.fd_prestat_dir_name.bind(host);
    host.fd_prestat_dir_name = (fd, p, size) => {
        if (fd === 3) return get(fd, p, size);
        host.writeBytes(p, bytes);
        return 0;
    };
    host.path_open = () => assert.fail("looked up a child of a malformed preopen");
    assert.throws(start, WebAssembly.RuntimeError);
}
const substituted = invoke(copy, [stale, root(fixture)], trapped("invalid-preopen-name"), {
    fd_prestat_dir_name(h, _, fd, p) {
        h.writeBytes(p, Buffer.from("/fixtures"));
        return 0;
    },
});
assert.deepEqual(substituted.on("path_open"), []);
const leaked = invoke(copy, [root(fixture)], trapped("descriptor-still-open"), { fd_close: () => 0 });
assert.equal(leaked.fields.at(-1), "fd_close");
for (const wrong of [0, 1, 2, 3, 4, 10, 0xffffffff]) {
    const result = invoke(copy, [root(fixture), other], trapped("invalid-opened-descriptor"), {
        path_open(h, original, ...args) {
            original(...args);
            h.writeU32(args[8], wrong);
            return 0;
        },
    });
    assert.deepEqual(result.on("fd_read"), []);
    assert.deepEqual(result.on("fd_close"), []);
}
for (const field of ["fd_prestat_dir_name", "path_open", "fd_read", "fd_close"]) {
    const result = invoke(copy, [root(fixture)], trapped(), {
        [field](host, original, ...args) {
            original(...args);
            return -1;
        },
    });
    assert.equal(result.fields.at(-1), field);
}
for (const count of [null, 2049, 0xffffffff]) {
    const result = invoke(copy, [root(fixture)], trapped(), {
        fd_read(h, _, fd, table, n, out) {
            if (count !== null) h.writeU32(out, count);
            return 0;
        },
    });
    assert.equal(result.fields.at(-1), "fd_read");
}
for (const field of ["path_open", "fd_read", "fd_close"]) {
    const result = invoke(copy, [root(fixture)], trapped("cancelled"), {
        [field](h, original, ...args) {
            if (field === "path_open") original(...args);
            throw new GuestTrap("cancelled");
        },
    });
    assert.equal(result.fields.at(-1), field);
}
const abort = new PreopenHost({ manifest: copy.manifest, preopens: [root(fixture)] });
abort.fd_read = () => { throw new Error("provider interrupted"); };
assert.throws(() => abort.run(copy.bytes), /provider interrupted/);
assert.deepEqual([...abort.descriptors.keys()], [3]);
assert.equal(abort.memory, null);
console.log("PASS: malformed prestat, missing outputs, invalid fd and counts, trap and cancellation cleanup");

// Call the host boundary directly. Observe the first file lookup, so these
// tests also catch an implementation that rejects after looking up the name.
const deny = error => error instanceof Refusal && error.diagnostic === "undeclared-capability";
const host = new PreopenHost({ manifest: makeManifest(grant), preopens: [root(fixture)],
    memory: new WebAssembly.Memory({ initial: 1 }) });
let lookups = 0;
const files = host.descriptors.get(3).files;
for (const op of ["has", "get"]) {
    const original = files[op].bind(files);
    files[op] = key => { ++lookups; return original(key); };
}
host.writeBytes(0, Buffer.from("docs/data.bin"));
const args = [3, 0, 0, 13, 0, 2n, 0n, 0, 128];
for (const [i, value] of [
    [0, 0], [0, 4], [1, 1], [4, 1], [4, 2], [4, 4], [4, 8],
    [5, 0n], [5, 66n], [5, -1n], [6, 2n], [7, 1],
]) {
    const changed = [...args];
    changed[i] = value;
    assert.throws(() => host.path_open(...changed), deny);
}
const invalid = ["", "/", "/absolute", "C:/path", "docs/a:b", "a\\b", "bad\0name", "./a", "a/.",
    ".", "..", "../escape", "a/../b", "a//b", "a/", "\uFEFFdocs/data.bin",
    "a".repeat(256), "a/".repeat(64) + "b", exact + "c"];
for (const path of [...invalid, Buffer.of(0xff), Buffer.of(0xc0, 0xaf)]) {
    const bytes = Buffer.from(path);
    host.writeBytes(0, bytes);
    assert.throws(() => host.path_open(3, 0, 0, bytes.length, 0, 2n, 0n, 0, 8192), deny);
}
assert.equal(lookups, 0);
assert.throws(() => host.fd_close(3), deny);
assert.throws(() => host.fd_read(0, 0, 1, 20), deny);
host.writeBytes(0, Buffer.from("docs/data.bin"));
assert.equal(host.path_open(...args), 0);
assert(lookups > 0);
host.fd_close(4);
assert.throws(() => host.fd_read(4, 0, 1, 20), deny);
for (const preopens of [
    [root({ kind: "symlink", to: "elsewhere" })], [root({ kind: "directory" })],
    [root("host filename")], [{ guest: "/x", symlinks: {} }], [root(empty), root(fixture)],
    [{ guest: "/x", files: { a: empty, "a/file": fixture } }],
    [{ guest: "/x", files: { "../escape": fixture } }], [{ guest: "/\ud800" }],
    [...last, root(fixture), other],
]) {
    assert.throws(() => new PreopenHost({ manifest: copy.manifest, preopens }), deny);
}
assert.throws(() => new PreopenHost({ manifest: makeManifest(), preopens: [root(empty)] }), deny);
assert.throws(() => validateModule(copy.bytes, makeManifest(["stdout", "stdin"])), deny);
console.log("PASS: forbidden names and flags stop before lookup, no ambient, symlink or stdin grant");

const simple = main(dir + name + attempt(8, ""));
const refuse = (source, reason, grants = grant, pages) => rejected(source, reason, grants, pages);
for (const grants of [null, [], ["stdin", "stdout", "random"]]) {
    refuse(simple, /line 4: E404: Preopen.open requires the preopen-read manifest grant/, grants);
}
const quoted = value => JSON.stringify(value).replaceAll("\\u0000", "\\0");
for (const path of invalid) {
    refuse(simple.replace('"docs/data.bin"', quoted(path)), /E405: Preopen.open requires a bounded relative literal/);
}
for (const guest of ["relative", "/", "/../dir", "/a//b", "/a\0b", "/" + "x".repeat(255)]) {
    refuse(simple.replace('"/fixtures"', quoted(guest)), /absolute guest alias/);
}
const malformed = Buffer.from(simple);
malformed[malformed.indexOf("docs/data.bin")] = 0xff;
refuse(malformed, /well-formed UTF-8/);
for (const [part, replacement, reason] of [
    ["take root: RootAuthority", "", /outer scope of root-aware main/],
    ['"/fixtures"', "root", /literal guest name/],
    ["edit dir", "take dir", /requires edit/],
    ["edit dir", "edit 3", /live command authority/],
    [dir, dir + dir.replace("let dir", "let dup"), /derived once/],
    [open, "Preopen.release(take dir) " + open, /live command authority/],
    [name, "let name = 1\n", /requires a Bytes name/],
    ["Preopen.open", "Preopen.write", /only open and consuming read/],
    ["Preopen.open", "Preopen.unlink", /only open and consuming read/],
    [open, open + "let unrelated = 1\n", /immediate match take/],
    ["Ok(file)", "Ok(_)", /must bind the opened File/],
    [read(8), "let x = file\n", /cannot be used as an Int/],
    [read(8), "let x = 1 " + read(8), /must begin with Preopen.read/],
    ["take file", "edit file", /consumes its File/],
    ["take file", "take dir", /live File/],
    [read(8), read(8) + read(1).replace("let r", "let next"), /live File/],
    [read(8), read(65537), /literal bound in 0\.\.65536/],
    [read(8), read("name"), /literal bound in 0\.\.65536/],
    ["Err(e)", "Ok(e)", /one Ok and one Err/],
]) {
    refuse(simple.replace(part, replacement), reason);
}
refuse(main(dir + name + open), /exhaustive match take/);
refuse(main(dir + name + open + "match take opened { Ok(file) => {}, Err(_) => {}, }"), /must begin with/);
refuse(main(dir + name + open + "match take opened { Ok(file) => { " + read(8) +
    " }, Err(_) => {}, }"), /exhaustive match take/);
refuse(echo(65536), /exceeds manifest memoryPages/, echoGrants, 1);
const input = "let input = Stdin.authorize(edit root)\n";
const stdin = "let stream = Stdin.read(edit input, 16)\n";
refuse(main(dir + input + stdin + "match take stream { Ok(name) => { " + attempt(4, "") +
    " }, Err(_) => {}, }"), /E405/, ["stdin", ...grant]);
refuse(main(dir + input + stdin), /stdin manifest grant/);
console.log("PASS: grants, literal paths and encoding, affine File and Result handling, page ceiling");

// Also execute the unmodified profile host, with no adapter interception.
const { host: original, start } = rawHost([root(fixture)]);
assert.deepEqual(executeReferenceCommand(original, start), success(fixture));
assert.deepEqual([...original.descriptors.keys()], [3]);

const all = [...echoGrants, "stdin", "stderr", "monotonic-clock", "random", "exit"];
const unused = main(dir + "if 3 < 2 { " + name + attempt(65536, "") + " } Preopen.release(take dir)");
for (const grants of [all, []]) {
    const dead = build(unused, grants, [], 1);
    assert.deepEqual(invoke(dead, [], success()).fields, []);
}
const mixed = main(input + output + dir + name +
    "let clock = MonotonicClock.authorize(edit root) let rng = Random.authorize(edit root)\n" +
    stdin + "match take stream { Ok(_) => {}, Err(_) => { return 1 }, }\n" +
    "let now = MonotonicClock.now(edit clock) match take now { Ok(_) => {}, Err(_) => { return 2 }, }\n" +
    "let rand = Random.fill(edit rng, 1) match take rand { Ok(_) => {}, Err(_) => { return 3 }, }\n" +
    attempt(8, send, "return 4", "return 5"));
const combined = build(mixed, all, ["fd_read", "fd_write", "clock_time_get", "random_get", "proc_exit",
    ...imports.slice(1)]);
const script = { stdin: Buffer.from("input"), monotonicClock: [7n], random: Buffer.of(0xff) };
const good = invoke(combined, [root(fixture)], success(fixture), {}, script);
assert.deepEqual(good.on("fd_read").map(c => c[1]), [0, 0, 4, 4]);
assert.deepEqual(invoke(combined, [root(sized(9))], success(empty, 4), {}, script).fields.slice(-2),
    ["fd_close", "proc_exit"]);
assert.deepEqual(invoke(combined, [], success(empty, 5), {}, script).fields.slice(-2), ["fd_prestat_get", "proc_exit"]);
const matrix = readFileSync(new URL("../../../stdlib/capabilities.tsv", import.meta.url), "utf8");
assert.match(matrix, /^wasi-command-preopen-read\tadapter\timplemented\ttask wasi-command-preopen-read\t/m);
console.log("PASS: frozen host, unused grants, shared fd_read, mixed import indices and early returns");
