import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import * as ids from "../traits-production-hir/ids.mjs";
import { legacyProjection } from "../traits-production-hir/oracle.mjs";
import { productionProjection } from "../traits-production-hir/projection.mjs";
import { positives, refusals } from "./cases.mjs";
import { mutations, textMutations } from "./mutations.mjs";

const work = process.argv[2];
const local = name => path.join(work, name);
const logical = "unit.kofun";
const read = file => fs.readFileSync(file, "utf8");
const seed = local("seed-O0");
const optimized = local("seed-O2");
const cc = process.env.CC || "cc";
const flags = ["-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic"];
let message = "";

function run(command, args, status = 0) {
    const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 8 << 20 });
    if (result.error) throw result.error;
    const label = [command, ...args].join(" ");
    assert.equal(result.status, status, label + "\n" + result.stdout + result.stderr);
    assert.equal(result.stderr, "", label);
    return result.stdout;
}

const host = loadCompiler({
    print(value) { message += text(value) + "\n"; },
    validate(source) {
        const file = local("validate.kofun");
        fs.writeFileSync(file, Buffer.from(source, "latin1"));
        return bytes(run(seed, ["--validate", file]).trimEnd());
    },
});

// Direct calls to the public compilers must agree, including before a
// failed publication. Preserve pre-existing destinations on the repeat.
function compile(sample) {
    const { name, source, code, primary } = sample;
    const status = !code ? 0 : code === "E2S244" ? 3 : 1;
    const files = [".c", ".ir", ".tokens"].map(ext => local(name + ext));
    let reference;
    const input = local(name + ".kofun");
    fs.writeFileSync(input, source);
    for (const [index, compiler] of [seed, optimized, host, optimized].entries()) {
        const location = index === 3 ? local("moved.kofun") : input;
        if (index === 3) fs.copyFileSync(input, location);
        const args = [location, ...files];
        for (const file of files) {
            fs.rmSync(file, { force: true });
            if (index === 3 && code) fs.writeFileSync(file, "previous");
        }
        let stdout;
        if (compiler === host) {
            message = "";
            const result = host.compile_file(...args.map(bytes));
            assert.equal(Number(result), status, name + " hosted: " + message);
            stdout = message;
        } else {
            stdout = run(compiler, ["--compile-outcome", ...args], status);
        }
        if (code) {
            assert.ok(stdout.startsWith("error[" + code + "]: "), name + "\n" + stdout);
            if (primary) assert.ok(stdout.endsWith(" at bytes " + primary.join("..") + "\n"), name + stdout);
            for (const file of files) {
                if (index === 3) assert.equal(read(file), "previous", file);
                else assert.equal(fs.existsSync(file), false, file);
            }
        } else {
            assert.equal(stdout, files[0] + "\n");
        }
        const result = code ? stdout : files.map(read);
        if (index) assert.deepEqual(result, reference, name + " compiler " + index);
        reference = result;
    }
    // The v1 sidecar cannot publish scopes invented for a concrete instance.
    const unsupported = !code || status === 3;
    const diagnostic = run(seed, ["--boundary", input], unsupported ? 3 : 1);
    if (unsupported) assert.match(diagnostic, /^error\[E2S244\]/, name);
    else assert.equal(diagnostic, reference, name + " typed sidecar");

    if (code) return;
    const [c, ir, tokens] = reference;
    assert.ok(tokens.length > 0);
    const projection = local(name + ".projection");
    assert.equal(run(optimized, ["--emit-trait-hir", input, projection, logical]), "");
    assert.equal(ir, read(projection));
    assert.doesNotMatch(ir, /^tc-/m);
    return { input, c, ir };
}

// Call the real concrete functions from the same translation unit. The
// harness supplies values and observes results. It never defines a slot.
function execute(sample, result) {
    const { name, calls, exit } = sample;
    const file = local(name + ".c");
    const harness = local(name + "-calls.c");
    let unit = "#include <string.h>\n#define main sample_entry\n#include \"" +
        path.basename(file) + "\"\n#undef main\nint main(void) {\n";
    if (name === "text") unit += "    char borrowed[] = \"test\";\n";
    for (const { fn, args, result: expected } of calls || []) {
        const symbol = "tc_f" + ids.symbol(logical, "local", "function", fn);
        const call = symbol + "(" + args + ")";
        const wrong = expected.startsWith('"') ? "strcmp(" + call + ", " + expected + ") != 0"
            : call + " != " + expected;
        unit += "    if (" + wrong + ") return 119;\n";
    }
    unit += "    return sample_entry();\n}\n";
    fs.writeFileSync(harness, unit);
    const exe = local(name + ".exe");
    const identifiers = new Set(result.c.match(/\btc_[a-z][0-9a-f_]+/g));
    assert.equal(new Set([...identifiers].map(id => id.slice(0, 31))).size, identifiers.size);
    assert.doesNotMatch(result.c, /\b(?:malloc|calloc|realloc|free|bsearch|strcmp|qsort)\s*\(/);
    for (const symbol of identifiers) assert.ok(symbol.length <= 255);
    run(process.env.ANALYZER_CC || "gcc", [...flags, "-O0", "-fanalyzer", "-c", harness, "-o", file + ".o"]);
    for (const mode of [["-O0"], ["-O2"], ["-O1", "-g", "-fsanitize=address,undefined", "-fno-omit-frame-pointer"]]) {
        run(cc, [...flags, ...mode, harness, "-o", exe]);
        assert.equal(run(exe, [], exit), "", name);
    }
}

function linkChecks({ input, c }, generate) {
    const hir = run(seed, ["--checked", input]);
    assert.equal(text(host.th_program(bytes(read(input)), logical)), hir);
    const file = local("private.hir");
    fs.writeFileSync(file, hir);
    assert.equal(run(seed, ["--lower", file]), c);
    assert.equal(text(host.tc_lower(bytes(hir), 0n, 5n)), c);
    let count = 0;
    for (const [label, corrupt] of generate(hir)) {
        assert.notEqual(corrupt, hir, label);
        fs.writeFileSync(file, corrupt);
        const expected = "error[E2S238]: inconsistent typed dictionary or call at bytes 0..5";
        assert.equal(run(seed, ["--lower", file], 1), expected, label);
        assert.equal(text(host.tc_lower(bytes(corrupt), 0n, 5n)), expected, label);
        count++;
    }
    return count;
}

function oracle(name) {
    const source = fileURLToPath(new URL("../trait-dictionary-c11/" + name, import.meta.url));
    const output = run(local("legacy"), [source + ".ir"]);
    assert.equal(output, read(source + ".stdout"));
    const hir = local("reference.hir");
    assert.equal(run(seed, ["--emit-trait-hir", source + ".kofun", hir, logical]), "");
    assert.deepEqual(productionProjection(read(hir), read(source + ".kofun"), logical),
        legacyProjection(read(source + ".ir"), read(source + ".kofun")));
    assert.match(output, /^(?:same-)?method-slot=0\nsame\[Int\]\(7,9\)=true$/m);
    if (name === "ordered_int") {
        assert.match(output, /earlier-method-slot=1\nearlier\[Int\]\(7,9\)=true/);
    }
}

const results = new Map();
for (const sample of positives()) {
    if (sample.oracle) oracle(sample.oracle);
    const result = compile(sample);
    execute(sample, result);
    results.set(sample.name, result);
}
const get = name => results.get(name).c;
assert.equal(get("multi"), get("reordered"));
assert.equal(get("at-depth"), get("reverse-depth"));
assert.equal(get("selected"), get("member-order"));
assert.notEqual(get("selected"), get("other-value"));
assert.doesNotMatch(get("unused"), /tc_[dtm][0-9a-f]/);
for (const [name, count] of [["choose", 1], ["ordered", 1], ["multi", 2], ["alias", 1]]) {
    assert.equal((get(name).match(/^static const tc_t/gm) || []).length, count, name);
}
assert.match(get("ordered"), /dict->slot0\(p0, p1\)/);
assert.match(get("ordered"), /dict->slot1\(p0, p1\)/);
assert.match(get("choose"), /\*const slot0/);
assert.equal((get("choose").match(/\(&tc_d/g) || []).length, 2);
const corruptions = linkChecks(results.get("selected"), mutations) + linkChecks(results.get("text"), textMutations);
const negative = refusals();
for (const sample of negative) compile(sample);
console.log("PASS: " + results.size + " trait programs, " + negative.length + " refusals, " +
    corruptions + " invalid links and operands, O0/O2, analyzer and sanitizers");
