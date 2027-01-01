// #1299. Only the public CLI produces the modules. The host reuses the
// frozen Preview 1 model for grants, stream contents and checked ranges.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    canonical, makeManifest, ReferenceHost, validateModule,
} from "../../../spec/wasi-command-profile-v1/model.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = path.join(root, "bin/kofun");
fs.mkdirSync(path.join(root, "build"), { recursive: true });
const dir = fs.mkdtempSync(path.join(root, "build/wasi-command-stdio."));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const env = { ...process.env, KOFUN_WASM_BUILD_DIR: path.join(dir, "compiler") };
const all = ["stdin", "stdout", "stderr"];
const target = "wasm32-wasi-command1";

function compile(source, grants, pages, output) {
    const args = ["build", "program.kofun", "--target", target, "-o", output];
    fs.writeFileSync(path.join(dir, "program.kofun"), source);
    if (grants) {
        const manifest = canonical({ ...makeManifest(grants), memoryPages: pages });
        fs.writeFileSync(path.join(dir, "manifest.json"), manifest);
        args.push("--wasi-manifest", "manifest.json");
    }
    const run = spawnSync(cli, args, { cwd: dir, env, encoding: "utf8", timeout: 60000 });
    if (run.error) throw run.error;
    return run;
}

function build(source, grants, expected, pages = 2) {
    const manifest = makeManifest(grants);
    const emit = name => {
        const result = compile(source, grants, pages, name);
        assert.equal(result.status, 0, result.stderr + source.slice(0, 480));
        const bytes = fs.readFileSync(path.join(dir, name));
        fs.unlinkSync(path.join(dir, name));
        return bytes;
    };
    const bytes = emit("first.wasm");
    assert.deepEqual(emit("second.wasm"), bytes);
    assert.deepEqual(validateModule(bytes, manifest).imports, expected);
    const module = new WebAssembly.Module(bytes);
    const identity = WebAssembly.Module.customSections(module, "kofun.wasi-command1");
    assert.equal(identity.length, 1);
    const digest = createHash("sha256").update(canonical({ ...manifest, memoryPages: pages })).digest("hex");
    assert.deepEqual(Buffer.from(identity[0]), Buffer.concat([Buffer.of(1, 64), Buffer.from(digest)]));
    return { bytes, module, manifest };
}

function refuse(source, reason, grants = all, pages = 2) {
    for (const prior of [false, true]) {
        const artifact = path.join(dir, "refused.wasm");
        if (prior) fs.writeFileSync(artifact, "prior");
        const result = compile(source, grants, pages, "refused.wasm");
        assert.equal(result.status, 1, result.stderr + source.slice(0, 240));
        assert.equal(result.stdout, "");
        assert.match(result.stderr, reason);
        if (prior) {
            assert.equal(fs.readFileSync(artifact, "utf8"), "prior");
            fs.unlinkSync(artifact);
        } else assert(!fs.existsSync(artifact));
        assert(!fs.readdirSync(dir).some(n => n.includes(".tmp.")));
    }
}

const main = body => "fn main(take root: RootAuthority) -> Int {\n" + body + "\nreturn 0\n}\n";
const input = "let input = Stdin.authorize(edit root)\n";
const output = "let output = Stdout.authorize(edit root)\n";
const error = "let error = Stderr.authorize(edit root)\n";
const literal = 'let msg = Bytes.from_utf8("ok")\n';
const match = (name, ok, bad = "") =>
    "match take " + name + " { Ok(_) => {" + ok + "}, Err(" + (bad ? "e" : "_") + ") => {" + bad + "}, }\n";
const write = (name, stream, value, failure = "") =>
    "let " + name + " = " + (stream === "output" ? "Stdout" : "Stderr") +
    ".write(edit " + stream + ", " + value + ")\n" + match(name, "", failure);
const show = (stream, value, name) => write(name, stream, value);
const read = bound => "let r = Stdin.read(edit input, " + bound + ")\n";
const echo = bound => main(input + output + error + literal + read(bound) +
    "match take r { Ok(data) => {" +
    "let n = Bytes.length(data) if n == 0 {" + show("error", "msg", "empty") + "}" +
    show("output", "data", "sent") + show("error", "data", "copied") +
    "}, Err(_) => {" + show("error", "msg", "bad") + "}, }\n" +
    "Stdin.release(take input) Stdout.release(take output) Stderr.release(take error)");
const both = ["fd_read", "fd_write"];
const onlyWrite = ["fd_write"];
const onlyRead = ["fd_read"];

// Limit one call without changing the program's requested vector layout.
// First validate every vector including those beyond a scripted short count.
function execute(product, stdin = Buffer.alloc(0), script = {}) {
    const host = new ReferenceHost({ manifest: product.manifest, stdin });
    const calls = [], trace = [];
    const invoke = method => (fd, table, count, result) => {
        assert(calls.length < 4096, "transfer did not make progress");
        assert(method === "fd_read" ? fd === 0 : fd === 1 || fd === 2);
        assert.equal(table, 1032);
        assert.equal(result, 1048);
        assert(count === 1 || count === 2);
        assert.equal(host.view().getBigUint64(table - 8, true), BigInt(count));
        const vectors = host.iovecs(table, count);
        for (const { base, length } of vectors) {
            assert(base >= 1064);
            assert(length > 0 && length <= 1024);
        }
        if (count === 2) {
            assert.equal(vectors[0].length, 1024);
            assert.equal(vectors[1].base, vectors[0].base + 1024);
        }
        const total = vectors.reduce((sum, v) => sum + v.length, 0);
        const step = calls.length;
        calls.push([fd, count, total]);
        if (script.before) {
            const errno = script.before(host, step, table, result, total);
            if (errno !== undefined) return errno;
        }
        if (script.limits) {
            let left = script.limits[step % script.limits.length];
            for (const [i, v] of vectors.entries()) {
                const size = Math.min(v.length, left);
                host.writeU32(table + i * 8 + 4, size);
                left -= size;
            }
        }
        const status = host[method](fd, table, count, result);
        trace.push([fd, host.view().getUint32(result, true)]);
        return status;
    };
    const api = { fd_read: invoke("fd_read"), fd_write: invoke("fd_write") };
    const { exports } = new WebAssembly.Instance(product.module, { wasi_snapshot_preview1: api });
    host.setMemory(exports.memory);
    const memory = Buffer.from(exports.memory.buffer);
    const guard = Buffer.alloc(16, 0x9b);
    guard.copy(memory, 1008);
    guard.copy(memory, memory.length - guard.length);
    try {
        assert.equal(exports._start(), undefined);
        assert.deepEqual(memory.subarray(1008, 1024), guard);
        assert.deepEqual(memory.subarray(-guard.length), guard);
        const stdout = Buffer.concat(host.stdout), stderr = Buffer.concat(host.stderr);
        // The reference host must have captured a copy before the call returned.
        memory.fill(0xa7);
        assert.deepEqual(Buffer.concat(host.stdout), stdout);
        assert.deepEqual(Buffer.concat(host.stderr), stderr);
        return { stdout, stderr, calls, trace, consumed: host.stdinOffset };
    } finally {
        host.setMemory(null);
        assert.equal(host.descriptors.size, 0);
    }
}
const binary = Buffer.from(Array.from({ length: 7051 }, (_, i) => (i * 23 + 255) & 255));
const program = build(echo(8192), all, both);
for (const size of [0, 1, 1024, 1025, 2048, 2049, binary.length]) {
    const data = binary.subarray(0, size);
    const script = { limits: [1, 1041, 513, 2048] };
    const result = execute(program, data, script);
    assert.deepEqual(execute(program, data, script), result);
    assert.deepEqual(result.stdout, data);
    assert.deepEqual(result.stderr, size ? data : Buffer.from("ok"));
    assert.equal(result.consumed, size);
    assert.deepEqual([...new Set(result.calls.map(c => c[0]))], size ? [0, 1, 2] : [0, 2]);
    assert(result.trace.some(([fd, n]) => fd === 0 && n === 0));
    if (size === binary.length) {
        for (const fd of [0, 1, 2]) assert(result.calls.some(([d, n]) => d === fd && n === 2));
    }
}
const maximum = Buffer.alloc(65537, 0xfe);
const full = execute(build(echo(65536), all, both), maximum);
assert.equal(full.consumed, 65536);
assert.deepEqual(full.stdout, maximum.subarray(0, 65536));
assert.deepEqual(full.stderr, full.stdout);
const empty = build(main(input + output + read(0) +
    "match take r { Ok(data) => {" + show("output", "data", "w") + "}, Err(_) => {}, }"), all, both);
assert.deepEqual(execute(empty, binary).calls, []);
const quiet = build(main(output + "Stdout.release(take output)"), all, []);
assert.deepEqual(execute(quiet).calls, []);
const unused = main(input + "if 2 < 1 {" + read(65536) + match("r", "") + "}");
assert.deepEqual(execute(build(unused, ["stdin"], [], 1)).calls, []);
assert.deepEqual(execute(build(unused, [], [], 1)).calls, []);
const afterReturn = main(output + literal + "if 1 == 1 { return 0 }" + show("output", "msg", "dead"));
assert.deepEqual(execute(build(afterReturn, ["stdout"], [])).calls, []);
const readOnly = build(main(input + read(3) + match("r", "")), ["stdin"], onlyRead);
assert.deepEqual(execute(readOnly, binary).trace, [[0, 3]]);
const say = main(output + literal + show("output", "msg", "sent"));
const outOnly = build(say, ["stdout"], onlyWrite);
assert.deepEqual(execute(outOnly).stdout, Buffer.from("ok"));
const errOnly = build(main(error + literal + show("error", "msg", "sent")), ["stderr"], onlyWrite);
assert.deepEqual(execute(errOnly).stderr, Buffer.from("ok"));
const unicode = 'let b = Bytes.from_utf8("木\\0\\n")\n';
const helper = "fn one() -> Int { return 1 }\n";
const ordered = helper + main(output + error + unicode +
    "if one() == 1 {" + show("output", "b", "first") + "}" +
    show("error", "b", "second") + show("output", "b", "third"));
const order = execute(build(ordered, all, onlyWrite));
assert.deepEqual(order.trace, [[1, 5], [2, 5], [1, 5]]);
assert.deepEqual(order.stdout, Buffer.from("木\0\n木\0\n"));
assert.deepEqual(order.stderr, Buffer.from("木\0\n"));
console.log("PASS: scoped imports, byte-exact partial and multi-iovec transfers, EOF, order and replay");

// On read error, no partial Bytes value may enter the success arm.
const failedRead = execute(program, binary, { limits: [7], before: (_, n) => n === 1 ? 5 : undefined });
assert.equal(failedRead.consumed, 7);
assert.equal(failedRead.stdout.length, 0);
assert.deepEqual(failedRead.stderr, Buffer.from("ok"));
const failure = main(output + error + literal + 'let zero = Bytes.from_utf8("zero")\n' +
    write("sent", "output", "msg", "let errno = IoError.errno(e)\n" +
        "if errno == 0 {" + show("error", "zero", "z") + "}" +
        "if errno == 28 {" + show("error", "msg", "host") + "}"));
const capture = build(failure, ["stdout", "stderr"], onlyWrite);
const partial = execute(capture, undefined, { limits: [1], before: (_, n) => n === 1 ? 28 : undefined });
assert.deepEqual(partial.stdout, Buffer.from("o"));
assert.deepEqual(partial.stderr, Buffer.from("ok"));
const stalled = execute(capture, undefined, { limits: [0, 4] });
assert.equal(stalled.stdout.length, 0);
assert.deepEqual(stalled.stderr, Buffer.from("zero"));
assert.deepEqual(stalled.trace, [[1, 0], [2, 4]]);
for (const product of [readOnly, outOnly]) {
    for (const before of [
        () => 0, // missing out-count, including on a second invocation
        () => 65536,
        () => -1,
        (host, _, table, result, total) => { host.writeU32(result, total + 1); return 0; },
    ]) assert.throws(() => execute(product, binary, { before }), WebAssembly.RuntimeError);
    for (const category of ["cancelled", "host trap"]) {
        const marker = new Error(category);
        assert.throws(() => execute(product, binary, { before() { throw marker; } }), e => e === marker);
    }
    // The reference host validates the entire vector before moving a byte.
    assert.throws(() => execute(product, binary, {
        before(host, _, table) { host.writeU32(table, 0xffffffff); },
    }), e => e.diagnostic === "boundary-out-of-range");
    assert.equal(execute(product, binary).calls.length, 1);
}

// In these single-operation modules the sole import is 0, main is 1,
// _start is 2 and the private transfer helper is 3. Repoint only this
// test copy's export. Drive malformed arguments through the real helper.
for (const [product, fd, other] of [[readOnly, 0, 1], [outOnly, 1, 2], [errOnly, 2, 1]]) {
    const bytes = Buffer.from(product.bytes);
    const key = Buffer.from("\x06_start\x00\x02", "latin1");
    const at = bytes.indexOf(key);
    assert(at >= 0 && at === bytes.lastIndexOf(key));
    bytes[at + key.length - 1] = 3;
    let calls = 0;
    const service = () => { ++calls; return 5; };
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
        wasi_snapshot_preview1: { fd_read: service, fd_write: service },
    });
    for (const args of [
        [other, 1056, 2], [99, 1056, 2], [fd, 1024, 2], [fd, 1057, 2],
        [fd, -8, 16], [fd, 1056, -1], [fd, 1056, 65537], [fd, 1064, 16],
    ]) assert.throws(() => exports._start(...args), WebAssembly.RuntimeError);
    if (fd !== 0) {
        const view = new DataView(exports.memory.buffer);
        view.setBigUint64(1056, 0x100000002n, true);
        assert.throws(() => exports._start(fd, 1056, 2), WebAssembly.RuntimeError);
        view.setBigUint64(1056, 2n, true);
    }
    assert.equal(calls, 0);
    assert.equal(exports._start(fd, 1056, 2), 5);
    assert.equal(calls, 1);
}
console.log("PASS: Host and WriteZero results, malformed counts, traps, cancellation and pre-call bounds");

// Authority, type, lifetime and publication failures. A manifest by itself
// cannot authorize an unbound handle or an operation on the wrong descriptor.
refuse(say, /line 4: Stdout.write requires the stdout manifest grant/, ["stderr"]);
refuse(say, /Stdout.write requires the stdout manifest grant/, null);
refuse(main(input + read(3) + match("r", "")), /stdin manifest grant/, ["preopen-read"]);
refuse(main(error + literal + show("error", "msg", "sent")), /stderr manifest grant/, ["stdout"]);
refuse(say.replace("take root: RootAuthority", ""), /root-aware main/);
refuse(say.replace("edit root", "edit fake"), /authorize\(edit root\)/);
refuse(say.replace("edit output", "edit 1"), /live standard stream/);
refuse(say.replace("Stdout.write", "Stderr.write"), /wrong standard stream/);
refuse(say.replace("let msg", "Stdout.release(take output) let msg"), /live standard stream/);
refuse(main(output + "let other = Stdout.authorize(edit root)"), /derived once/);
refuse(main(output + "let x = output"), /cannot be used as an Int/);
refuse(main(output + "let n = 0 let w = Stdout.write(edit output, n)"), /requires Bytes/);
refuse(main(input + read(65537)), /0\.\.65536/);
refuse(echo(65536), /exceeds manifest memoryPages/, all, 1);
refuse(main(input + read(1)), /exhaustive match take/);
refuse(main(input + read(1) + match("r", "") + match("r", "")), /unconsumed/);
refuse(say.replace("Err(_)", "Ok(_)"), /one Ok and one Err/);
refuse(main(input + read(1) + "if 1 == 1 {" + match("r", "") + "}"), /in this block/);
refuse(main(input + read(1) + match("r", "") + "let n = Bytes.length(r)"), /expected Bytes/);
refuse(say.replace("Ok(_)", "Ok(bytes)"), /Unit write result/);
refuse(main("let Stdout = 1 " + output), /shadowed name/);
refuse(main(output + literal + "Stdout.write(edit output, msg)"), /bind the Result/);
refuse(main('let bad = Bytes.from_utf8("' + "x".repeat(65537) + '")'), /exceeds 65536/);
console.log("PASS: missing grants, wrong handle or payload, use after release and output preservation");
