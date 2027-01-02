import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import { analyse, features, sample } from "./cases.mjs";

const [work, root] = process.argv.slice(2);
const requested = process.env.KOFUN_ADT_SEEDS;
const range = /^(\d+)(?:-(\d+))?$/.exec(requested || "1-160");
assert.ok(range, "KOFUN_ADT_SEEDS is a seed or a range such as 40-80");
const first = Number(range[1]), last = Number(range[2] ?? range[1]);
assert.ok(first <= last, "empty seed range");
const seeds = Array.from({ length: last - first + 1 }, (_, i) => first + i);
const run = promisify(execFile);
const EXTENSIONS = [".c", ".ir", ".tokens"];
const strictC = args => outcome(process.env.CC || "cc", ["-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic",
    "-I" + path.join(root, "bootstrap/stage2"), ...args]);

async function outcome(file, args, cwd) {
    try {
        const { stdout, stderr } = await run(file, args, { cwd, encoding: "utf8", maxBuffer: 16 << 20, timeout: 120000 });
        return { status: 0, stdout, stderr };
    } catch (error) {
        return { status: error.code, signal: error.signal, stdout: error.stdout, stderr: error.stderr };
    }
}

// The flat enum check keeps its own wording. It must still name the same arm,
// or the same missing constructors. Returns whether the general check spoke.
function checkDiagnostic(c, out) {
    const { redundant, missing, root: open } = c.verdict;
    if (redundant) {
        const span = c.spans[redundant.arm];
        const [start, end] = redundant.alt === null ? span.arm : span.alts[redundant.alt];
        const general = `error[E2S26]: unreachable match ${redundant.alt === null ? "arm" : "alternative"} at bytes ${start}..${end}\n`;
        const flat = out.startsWith("error[E2S26]: ") && out.endsWith(` at byte ${start}\n`);
        assert.ok(out === general || flat, `expected ${general}received ${out}`);
        return out === general;
    } else {
        const general = out.includes("missing pattern `" + missing + "`");
        const flat = out.includes("missing constructors " + open.join(", ") + " at byte");
        assert.ok(out.startsWith("error[E2S25]: ") && (general || flat),
            `expected E2S25 for ${missing}, received ${out}`);
        return general;
    }
}

async function check(c) {
    const directory = path.join(work, String(c.seed));
    fs.mkdirSync(directory);
    const local = name => path.join(directory, name);
    const input = local("case.kofun");
    const products = EXTENSIONS.map(e => local("case" + e));
    fs.writeFileSync(input, c.source);
    const rejected = Boolean(c.verdict.redundant || c.verdict.missing);
    if (rejected) for (const f of products) fs.writeFileSync(f, "previous\n");
    const built = await outcome(path.join(work, "seed"), ["--compile-outcome", input, ...products]);
    assert.equal(built.stderr, "");
    if (rejected) {
        assert.equal(built.status, 1, built.stdout);
        // The flat check publishes its structural IR and tokens before it
        // refuses. Neither check may replace the C.
        const kept = checkDiagnostic(c, built.stdout) ? products : products.slice(0, 1);
        for (const f of kept) assert.equal(fs.readFileSync(f, "utf8"), "previous\n", "a refusal changed " + f);
        return built.stdout;
    }
    assert.equal(built.status, 0, "refused a valid match: " + built.stdout);
    // GCC loses the tag test around a nested payload read once sanitizers are
    // on (#2004), so that one warning is off for the sanitized build only.
    const builds = [["O0", "-O0"], ["O2", "-O2", "-fsanitize=address,undefined", "-fno-sanitize-recover=all",
        "-Wno-maybe-uninitialized"]];
    for (const [name, ...options] of builds) {
        const program = local(name);
        const cc = await strictC([...options, products[0], "-o", program]);
        assert.equal(cc.status, 0, cc.stderr);
        const ran = await outcome(program, [], directory);
        assert.equal(ran.status, 0, name + " " + ran.stderr);
        assert.equal(ran.stderr, "", name);
        assert.deepEqual(ran.stdout.trim().split("\n").map(Number), c.expected, name + " results");
    }
    return null;
}

const cases = seeds.map(sample);
const failures = [];
const refusals = new Map();
let next = 0;
await Promise.all(Array.from({ length: Math.min(8, os.availableParallelism()) }, async () => {
    while (next < cases.length) {
        const c = cases[next++];
        try { refusals.set(c.seed, await check(c)); }
        catch (error) { failures.push({ seed: c.seed, message: error.message }); }
    }
}));
failures.sort((a, b) => a.seed - b.seed);
for (const f of failures.slice(0, 5)) {
    console.error(`FAIL seed ${f.seed}: ${f.message.slice(0, 600)}\n--- replay: KOFUN_ADT_SEEDS=${f.seed} task adt-match-seeded\n${cases[f.seed - first].source}`);
}
assert.equal(failures.length, 0, `${failures.length} of ${cases.length} seeds failed`);

// The maintained Kofun source must publish the same bytes as the C seed.
let printed;
const host = loadCompiler({
    print(value) { printed += text(value) + "\n"; },
    validate(source) {
        const file = path.join(work, "validate.kofun");
        fs.writeFileSync(file, Buffer.from(source, "latin1"));
        const result = spawnSync(path.join(work, "validator"), ["--validate", file], { encoding: "utf8" });
        assert.equal(result.status, 0, result.stderr);
        return bytes(result.stdout.trimEnd());
    },
});
let compared = 0;
for (const c of cases.filter((_, i) => i % 12 === 0)) {
    const directory = path.join(work, String(c.seed));
    const input = path.join(directory, "case.kofun");
    const products = EXTENSIONS.map(e => path.join(directory, "hosted" + e));
    printed = "";
    const refusal = refusals.get(c.seed);
    assert.equal(Number(host.compile_file(...[input, ...products].map(bytes))), refusal ? 1 : 0, `seed ${c.seed}: ${printed}`);
    if (refusal) assert.equal(printed, refusal, `seed ${c.seed}`);
    else for (const [i, e] of EXTENSIONS.entries())
        assert.deepEqual(fs.readFileSync(products[i]), fs.readFileSync(path.join(directory, "case" + e)), `seed ${c.seed} ${e}`);
    ++compared;
}

// #2003. A unit on the checked-plan lowering has no flat checker behind it.
// The seeds rarely produce a flat invalid match, so each shape is pinned here.
const E = "type E = | A | B\n\n", ID = "fn id(x: Int) -> Int { return x }\n\n";
const CALLING = "fn g(v: E) -> Int { return match v { A => { id(1) + id(2) }, _ => { 0 } } }\n\n";
const taking = arms => E + "fn f(take v: E) -> Int { match take v { " + arms + " } return 9 }\n\nfn main() {}\n";
const REFUSED = [
    ["E2S25", taking("A => { return 0 },")],
    ["E2S25", taking("A if 1 > 0 => { return 0 }, B => { return 1 },")],
    ["E2S26", taking("A => { return 0 }, A => { return 1 }, _ => { return 2 },")],
    ["E2S25", "type O[T] = | N | S(item: T)\n\nfn f(take v: O[Text]) -> Int { match take v { S(x) => { return len(x) }, } return 9 }\n\nfn main() {}\n"],
    ["E2S25", ID + E + "fn f(v: E) -> Int { return match v { A => { id(1) + id(2) }, } }\n\nfn main() {}\n"],
    ["E2S25", ID + E + CALLING + "fn f(v: E) -> Int { match v { A => { return 7 }, } return 9 }\n\nfn main() {}\n"],
    ["E2S26", ID + E + CALLING + "fn f(v: E) -> Int { match v { A => { return 7 }, A => { return 8 }, _ => { return 6 }, } return 9 }\n\nfn main() {}\n"],
];
for (const [i, [code, source]] of REFUSED.entries()) {
    const directory = path.join(work, "refused" + i);
    fs.mkdirSync(directory);
    const input = path.join(directory, "case.kofun");
    const products = EXTENSIONS.map(e => path.join(directory, "case" + e));
    fs.writeFileSync(input, source);
    const built = await outcome(path.join(work, "seed"), ["--compile-outcome", input, ...products]);
    assert.equal(built.status, 1, "accepted an invalid match:\n" + source);
    assert.ok(built.stdout.startsWith(`error[${code}]: `), built.stdout + source);
    assert.ok(!fs.existsSync(products[0]), "a refusal published C:\n" + source);
    printed = "";
    assert.equal(Number(host.compile_file(...[input, ...products].map(bytes))), 1, printed + source);
    assert.equal(printed, built.stdout, source);
}
console.log(`PASS: ${REFUSED.length} invalid matches on the checked-plan lowering are refused by both compilers`);

// #2001, #2006. A concrete Text or Bool payload, with no nested pattern anywhere
// in the file.
const PAYLOADS = [
    ["Text", "fn f(v: E) -> Int { match v { T(s) => { return len(s) }, N => { return 0 }, } }\n\n" +
        "fn main() { print(f(T(\"ab\"))) }\n", "2\n"],
    ["Bool", "fn f(v: E) -> Int { match v { T(x) => { if x { return 1 }\n return 2 }, N => { return 3 }, } }\n\n" +
        "fn main() { print(f(T(true))) print(f(T(false))) }\n", "1\n2\n"],
];
for (const [type, body, expected] of PAYLOADS) {
    const directory = path.join(work, type.toLowerCase());
    fs.mkdirSync(directory);
    const input = path.join(directory, "case.kofun");
    const products = EXTENSIONS.map(e => path.join(directory, "case" + e));
    fs.writeFileSync(input, `type E =\n    | T(item: ${type})\n    | N\n\n` + body);
    const built = await outcome(path.join(work, "seed"), ["--compile-outcome", input, ...products]);
    assert.equal(built.status, 0, built.stdout);
    const cc = await strictC([products[0], "-o", path.join(directory, "run")]);
    assert.equal(cc.status, 0, cc.stderr);
    assert.equal((await outcome(path.join(directory, "run"), [], directory)).stdout, expected);
    const hosted = EXTENSIONS.map(e => path.join(directory, "hosted" + e));
    printed = "";
    assert.equal(Number(host.compile_file(...[input, ...hosted].map(bytes))), 0, printed);
    for (const [i, file] of hosted.entries()) assert.deepEqual(fs.readFileSync(file), fs.readFileSync(products[i]));
    console.log(`PASS: a concrete ${type} payload compiles and runs without a nested pattern`);
}

const count = kind => cases.filter(c => kind === "accepted"
    ? !c.verdict.missing && !c.verdict.redundant : c.verdict[kind]).length;
const summary = ["accepted", "missing", "redundant"].map(k => [k, count(k)]);
if (!requested) {
    // Generator drift must not leave a gate that passes on nothing.
    for (const [kind, n] of summary) assert.ok(n >= 25, `only ${n} ${kind} cases`);
    const accepted = cases.filter(c => c.expected.length).map(features);
    for (const key of ["guard", "alternative", "nested", "nestedSingle", "binding", "valued", "generic", "text", "take", "calls"])
        assert.ok(accepted.filter(f => f[key]).length >= 5, "too few accepted cases with " + key);
    // Both lowering routes must be refusing, not only accepting (#2003).
    const refused = cases.filter(c => c.verdict.missing || c.verdict.redundant).map(features);
    for (const key of ["take", "calls"])
        assert.ok(refused.filter(f => f[key]).length >= 10, "too few refused cases with " + key);
    // The compiler agreed with the oracle on every seed above, so a broken
    // rule that changes a verdict here is a rule these seeds can catch.
    for (const mutant of ["guards-cover", "reverse-order"]) {
        assert.ok(cases.some(c => JSON.stringify(analyse(c.decls, c.list, mutant)) !== JSON.stringify(c.verdict)),
            mutant + " changes no verdict");
    }
}
console.log(`PASS: seeds ${first}..${last} agree with the oracle (${summary.map(([k, n]) => n + " " + k).join(", ")}), ` +
    `${cases.reduce((n, c) => n + c.expected.length, 0)} calls at -O0 and -O2 with sanitizers`);
console.log(`PASS: ${compared} of them are byte-identical through the maintained Kofun source`);
