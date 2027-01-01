// #1300. Run the actual command on #1098's deterministic Preview 1 host.
// All provider calls pass through the trace, including proc_exit(0).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
    executeReferenceCommand, GuestTrap, makeManifest, ReferenceHost, validateModule,
} from "../../../spec/wasi-command-profile-v1/model.mjs";
import { build, refuse as rejected } from "../wasi-command/program.mjs";

const all = ["stdin", "stdout", "stderr", "monotonic-clock", "random", "exit"];
const refuse = (source, reason, grants = all, pages) => rejected(source, reason, grants, pages);
const root = body => `fn main(take root: RootAuthority) -> Int {\n${body}\n}`;
const plain = status => `fn main() -> Int { return ${status} }`;
const clock = "let clock = MonotonicClock.authorize(edit root)\n";
const random = "let rng = Random.authorize(edit root)\n";
const exit = "let quit = Exit.authorize(edit root)\n";
const output = "let output = Stdout.authorize(edit root)\n";
const trap = "let fail = 1 // 0";
const requireInt = (v, n) => `if ${v} != ${n} { ${trap} }\n`;
const matched = (r, ok = "", err = trap) =>
    `match take ${r} { Ok(value) => { ${ok} }, Err(e) => { ${err} }, }\n`;
const send = `let w = Stdout.write(edit output, value)
    match take w { Ok(_) => {}, Err(_) => { ${trap} } }\n`;
const now = (args = "", name = "time") => `let ${name} = MonotonicClock.now(edit clock${args})\n`;
const fill = n => `let bytes = Random.fill(edit rng, ${n})\n`;
const length = n => "let n = Bytes.length(value)\n" + requireInt("n", n);
const success = (code = 0, stdout = Buffer.alloc(0)) =>
    ({ kind: "exit", code, stdout_hex: stdout.toString("hex"), stderr_hex: "" });

function instantiate({ module, manifest }, script = {}, overrides = {}) {
    const host = new ReferenceHost({ manifest, ...script });
    const calls = [];
    const imports = {};
    for (const { name } of WebAssembly.Module.imports(module)) {
        imports[name] = (...args) => {
            calls.push([name, ...args]);
            return overrides[name] ? overrides[name](host, ...args) : host[name](...args);
        };
    }
    const { memory, _start } = new WebAssembly.Instance(module, { wasi_snapshot_preview1: imports }).exports;
    host.setMemory(memory);
    const run = () => executeReferenceCommand(host, _start);
    return { host, calls, memory, run };
}

function check(program, expected, script, overrides) {
    const instance = instantiate(program, script, overrides);
    assert.deepEqual(instance.run(), expected);
    return instance;
}

const onlyExit = ["proc_exit"];
const onlyClock = ["clock_time_get"];
const onlyRandom = ["random_get"];
const zero = build(plain(0), all, []);
assert.deepEqual(check(zero, success()).calls, []);
for (const status of [1, 7, 255]) {
    const command = build(plain(status), ["exit"], onlyExit);
    assert.deepEqual(check(command, success(status)).calls, [["proc_exit", status]]);
}
const computed = build("fn twice(n: Int) -> Int { return n * 2 }\n" + plain("twice(63) + 1"), all, onlyExit);
assert.deepEqual(check(computed, success(127)).calls, [["proc_exit", 127]]);
assert.deepEqual(check(build(plain("1 - 1"), all, onlyExit), success()).calls, []);
const explicit = n => root(exit + `Exit.exit(take quit, ${n})`);
for (const status of [0, 91, 255]) {
    const command = build(explicit(status), all, onlyExit);
    assert.deepEqual(check(command, success(status)).calls, [["proc_exit", status]]);
    const returning = instantiate(command, {}, { proc_exit: () => {} });
    assert.throws(returning.run, WebAssembly.RuntimeError);
    assert.equal(returning.calls.length, 1);
}
for (const source of [plain("0 - 1"), plain("255 + 1"), explicit("4294967296 + 9"), plain("1 // 0")]) {
    const instance = instantiate(build(source, all, onlyExit));
    assert.throws(instance.run, WebAssembly.RuntimeError);
    assert.deepEqual(instance.calls, []);
}
console.log("PASS: normal, explicit and computed statuses, range checks, traps and nonreturning proc_exit");

const clockProgram = (args, ok, err) =>
    build(root(clock + now(args) + matched("time", ok, err) + "return 0"), all, onlyClock);
const reading = clockProgram("", requireInt("value", 42));
const simple = check(reading, success(), { monotonicClock: [42n] });
assert.deepEqual(simple.calls.map(c => c.slice(0, 3)), [["clock_time_get", 1, 0n]]);
const bytesOnly = build(root(random + fill(1) + matched("bytes", length(1)) + "return 0"), all, onlyRandom);
assert.equal(check(bytesOnly, success(), { random: Buffer.of(0xff) }).host.randomOffset, 1);

// Hold two outstanding successful reads across a provider call and
// consume them out of order. The second value cannot fit in a JS Number.
const signedMax = (1n << 63n) - 1n;
const pair = build(root(clock + now(", 1, 7", "first") + now(`, 1, ${signedMax}`, "second") +
    matched("second", requireInt("value", signedMax)) + matched("first", requireInt("value", 0)) +
    "MonotonicClock.release(take clock) return 0"), ["monotonic-clock"], onlyClock);
const pairRun = check(pair, success(), { monotonicClock: [0n, signedMax] });
assert.deepEqual(pairRun.calls.map(c => c.slice(0, 3)),
    [["clock_time_get", 1, 7n], ["clock_time_get", 1, signedMax]]);
const addresses = pairRun.calls.map(c => c[3]);
assert.notEqual(addresses[0], addresses[1]);
for (const address of addresses) assert.equal(address % 8, 0);

const clockError = (kind, errno) =>
    "let k = ClockError.kind(e) let detail = ClockError.errno(e) " +
    requireInt("k", kind) + requireInt("detail", errno);
for (const id of [0, 2, 4294967295]) {
    const invalid = clockProgram(`, ${id}, 1`, trap, clockError(2, 0));
    assert.deepEqual(check(invalid, success()).calls, []);
}
const overflow = clockProgram("", trap, clockError(3, 0));
for (const ns of [1n << 63n, (1n << 64n) - 1n]) {
    assert.equal(check(overflow, success(), { monotonicClock: [ns] }).host.clockIndex, 1);
}
const failedClock = clockProgram("", trap, clockError(1, 65535));
assert.equal(check(failedClock, success(), {}, { clock_time_get: () => 65535 }).calls.length, 1);
console.log("PASS: monotonic ID, exact i64 precision and times, identity, overflow and provider errors");

// Inspect raw bytes both in guest memory and after repeated fd_write.
// The reference provider consumes a single script, including embedded NUL.
const pattern = Buffer.from(Array.from({ length: 131072 }, (_, i) => (i * 73 + 0xff) & 255));
const randomStream = n => root(random + output + fill(n) + matched("bytes", length(n) + send) +
    "Random.release(take rng) return 0");
for (const n of [0, 1, 65535, 65536, 65537, 131072]) {
    const command = build(randomStream(n), ["random", "stdout"], ["fd_write", "random_get"], 3);
    const data = pattern.subarray(0, n);
    const script = { random: data };
    const instance = check(command, success(0, data), script);
    assert.deepEqual(check(command, success(0, data), script).calls, instance.calls);
    const [name, ptr, count] = instance.calls[0];
    assert.equal(name, "random_get");
    assert.equal(count, n);
    assert.equal(ptr % 8, 0);
    assert.equal(instance.host.randomOffset, n);
    assert.equal(instance.calls.filter(c => c[0] === name).length, 1);
    assert.equal(new DataView(instance.memory.buffer).getBigUint64(ptr - 8, true), BigInt(n));
    assert.deepEqual(Buffer.from(instance.memory.buffer, ptr, n), data);
}

// With the #1297 layout this leaves exactly eight bytes for the second
// header. The empty request's payload begins one past the last byte.
const edgeSource = root(random + fill(64464) + matched("bytes", length(64464)) +
    "let empty = Random.fill(edit rng, 0)\n" + matched("empty", length(0)) + "return 0");
const edge = build(edgeSource, ["random"], onlyRandom, 1);
const edgeRun = check(edge, success(), { random: pattern });
assert.deepEqual(edgeRun.calls, [["random_get", 1064, 64464], ["random_get", 65536, 0]]);
refuse(edgeSource.replace("rng, 0", "rng, 1"), /exceeds manifest memoryPages/, ["random"], 1);
check(bytesOnly, { kind: "trap", category: "boundary-out-of-range" });

const partial = build(root(random + fill(19) + matched("bytes", trap,
    "let detail = RandomError.errno(e) " + requireInt("detail", 28)) + "return 0"), all, onlyRandom);
const retry = instantiate(partial, {}, {
    random_get(host, ptr, n) {
        assert.deepEqual(host.readBytes(ptr - 8, n + 8), Buffer.alloc(n + 8));
        host.writeBytes(ptr, pattern.subarray(0, n - 1));
        return 28;
    },
});
for (let i = 0; i < 2; ++i) {
    assert.deepEqual(retry.run(), success());
    const [, ptr, n] = retry.calls[i];
    assert.deepEqual(retry.host.readBytes(ptr - 8, n + 8), Buffer.alloc(n + 8));
    // Poison the old object and its neighbours before reusing the instance.
    if (!i) retry.host.writeBytes(ptr - 9, Buffer.alloc(n + 10, 0xcd));
    else {
        assert.equal(retry.host.readBytes(ptr - 9, 1)[0], 0xcd);
        assert.equal(retry.host.readBytes(ptr + n, 1)[0], 0xcd);
    }
}
assert.equal(retry.calls.length, 2);
console.log("PASS: empty through two-page random fills, one call, exact bytes, errno cleanup and replay");

// Exercise each field together. Helpers, adapters and the entrypoint
// share one function index space even when all five imports are present.
const combined = build(`
fn status(n: Int) -> Int { return n + 2 }
fn main(take root: RootAuthority) -> Int {
    let input = Stdin.authorize(edit root)
    let out = Stdout.authorize(edit root)
    let c = MonotonicClock.authorize(edit root)
    let r = Random.authorize(edit root)
    let q = Exit.authorize(edit root)
    let read = Stdin.read(edit input, 1)
    match take read {
        Ok(prefix) => {
            let sent = Stdout.write(edit out, prefix)
            match take sent { Ok(_) => {}, Err(_) => { return 1 } }
        },
        Err(_) => { return 2 },
    }
    let t = MonotonicClock.now(edit c)
    match take t {
        Ok(ns) => {
            let rand = Random.fill(edit r, 5)
            match take rand {
                Ok(data) => {
                    let w = Stdout.write(edit out, data)
                    match take w {
                        Ok(_) => { Exit.exit(take q, status(ns)) },
                        Err(_) => { return 3 },
                    }
                },
                Err(e) => { let code = RandomError.errno(e) return code },
            }
        },
        Err(e) => { let code = ClockError.errno(e) return code },
    }
}`, all, ["fd_read", "fd_write", "clock_time_get", "random_get", "proc_exit"]);
const input = Buffer.of(0x41);
const script = { stdin: input, monotonicClock: [77n], random: Buffer.of(0, 0xff, 1, 2, 3) };
const combinedRun = check(combined, success(79, Buffer.concat([input, script.random])), script);
assert.deepEqual(combinedRun.calls.map(c => c[0]),
    ["fd_read", "fd_write", "clock_time_get", "random_get", "fd_write", "proc_exit"]);
const short = check(combined, success(29, input), script, { clock_time_get: () => 29 });
assert.deepEqual(short.calls.map(c => c[0]), ["fd_read", "fd_write", "clock_time_get", "proc_exit"]);
check(combined, success(61, input), script, { random_get: () => 61 });
check(combined, { kind: "trap", category: "cancelled" }, script, {
    random_get() { throw new GuestTrap("cancelled"); },
});

for (const [command, field] of [[reading, "clock_time_get"], [bytesOnly, "random_get"]]) {
    for (const bad of [-1, 65536]) {
        const instance = instantiate(command, {}, { [field]: () => bad });
        assert.throws(instance.run, WebAssembly.RuntimeError);
        assert.equal(instance.calls.length, 1);
    }
    // A one-import command has main at 1, _start at 2, and the private
    // adapter at 3. Expose that adapter on a copy to check bad borrows.
    const bytes = Buffer.from(command.bytes);
    const key = Buffer.from("\x06_start\x00\x02", "latin1");
    const at = bytes.indexOf(key);
    assert(at >= 0 && at === bytes.lastIndexOf(key));
    bytes[at + key.length - 1] = 3;
    let called = false;
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
        wasi_snapshot_preview1: { [field]() { called = true; return 0; } },
    });
    const invalid = field === "random_get"
        ? [[0, 0], [1057, 1], [-8, 8], [1056, -1], [1056, 131073], [1064, 1]]
        : [[1, -1n, 1056], [1, 0n, 0], [1, 0n, 1057], [1, 0n, -8], [1, 0n, 1064]];
    for (const args of invalid) assert.throws(() => exports._start(...args), WebAssembly.RuntimeError);
    assert.equal(called, false);
}
console.log("PASS: mixed indices and typed early returns, provider traps, invalid errno and bounds");

// Grants alone, or unreachable calls, do not change the import set.
const unused = root(clock + random + exit +
    "if 3 < 2 { " + now() + matched("time") + fill(131072) + matched("bytes") +
    "Exit.exit(take quit, 2) }\n" +
    "MonotonicClock.release(take clock) Random.release(take rng) Exit.release(take quit) return 0");
for (const grants of [all, []]) assert.deepEqual(check(build(unused, grants, [], 1), success()).calls, []);
const noRandom = root(random + "if 1 == 1 { return 0 } " + fill(1) + matched("bytes") + "return 0");
check(build(noRandom, [], []), success());
for (const [field, grant] of [
    ["clock_time_get", "monotonic-clock"], ["random_get", "random"], ["proc_exit", "exit"],
]) {
    const denied = makeManifest(all.filter(name => name !== grant));
    assert.throws(() => validateModule(combined.bytes, denied),
        e => e.diagnostic === "undeclared-capability" && e.message.includes(field));
    const changed = Buffer.from(combined.bytes);
    const offset = changed.indexOf(field);
    assert(offset >= 0 && offset === changed.lastIndexOf(field));
    changed[offset] = "x".charCodeAt(0);
    assert(WebAssembly.validate(changed));
    assert.throws(() => validateModule(changed, combined.manifest), e => e.diagnostic === "unknown-import");
}
const wantTime = root(clock + now() + matched("time") + "return 0");
const wantBytes = root(random + fill(4) + matched("bytes") + "return 0");
refuse(wantTime, /line 3: MonotonicClock.now requires the monotonic-clock manifest grant/, ["random", "exit"]);
refuse(wantBytes, /line 3: Random.fill requires the random manifest grant/, ["monotonic-clock", "exit"]);
refuse(explicit(0), /line 3: Exit.exit requires the exit manifest grant/, ["monotonic-clock", "random"]);
refuse(plain(1), /exit manifest grant/, null);
refuse(wantTime, /monotonic-clock manifest grant/, null);
refuse(wantBytes, /random manifest grant/, null);
refuse(wantTime.replace("take root: RootAuthority", ""), /root-aware main/);
refuse(wantTime.replace("edit clock", "edit root"), /live command authority/);
refuse(wantTime.replace(clock, random).replace("edit clock", "edit rng"), /wrong command authority/);
refuse(wantTime.replace(clock, clock + "MonotonicClock.release(take clock) "), /live command authority/);
refuse(wantTime.replace(clock, clock + "let other = MonotonicClock.authorize(edit root) "), /derived once/);
refuse(wantTime.replace("edit clock", "edit clock, 4294967296, 0"), /u32 clock ID/);
refuse(wantTime.replace("edit clock", "edit clock, 1, -1"), /nonnegative Int precision/);
refuse(wantTime.replace("edit clock", "edit clock, 1, 9223372036854775808"), /nonnegative Int precision/);
refuse(wantBytes.replace("edit rng", "edit 0"), /live command authority/);
refuse(wantBytes.replace("edit rng", "take rng"), /requires edit/);
refuse(wantBytes.replace("edit rng, 4", "edit rng, 131073"), /0\.\.131072/);
refuse(randomStream(131072), /exceeds manifest memoryPages/, all, 2);
refuse(root(random + fill(1) + "return 0"), /exhaustive match take/);
refuse(root(clock + now() + matched("time") + matched("time") + "return 0"), /unconsumed/);
refuse(root(clock + now() + matched("time", "let n = Bytes.length(value)") + "return 0"), /expected Bytes/);
refuse(root(random + fill(1) + matched("bytes", "", "let k = ClockError.kind(e)") + "return 0"),
    /expected ClockError/);
refuse(explicit(0).replace("take quit", "edit quit"), /consumes the exit authority/);
refuse(explicit(0).replace(exit, exit + "Exit.release(take quit) "), /live command authority/);
refuse(explicit(0).replace(exit, random).replace("take quit", "take rng"), /wrong command authority/);
refuse(explicit(256), /exit status must be in 0\.\.255/);
refuse(explicit(-1), /exit status must be in 0\.\.255/);
refuse(root(exit + "Exit.exit(take quit, 0) return 0"), /statement follows return/);
refuse(root(clock + exit + now() + "Exit.exit(take quit, 1)"), /exhaustive match take/);
const rows = readFileSync(new URL("../../../stdlib/capabilities.tsv", import.meta.url), "utf8")
    .split("\n").map(line => line.split("\t"));
for (const operation of ["clock", "random", "exit"]) {
    const matches = rows.filter(([job]) => job === "wasi-command-" + operation);
    assert.equal(matches.length, 1, operation);
    assert.deepEqual(matches[0].slice(1, 4), ["adapter", "implemented", "task wasi-command-clock-random-exit"]);
}
console.log("PASS: separate evidence rows, grant and import mutations, ownership and output preservation");
