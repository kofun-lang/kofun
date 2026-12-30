// #1922. Exercise both production entries, including repeated use of a
// process and a change of filename and ambient environment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import { cases as operations } from "./cases.mjs";
import { checkFacts, proveChecks, readOrigin } from "./facts.mjs";
import { checkKeys } from "./profile.mjs";

const [work, mode] = process.argv.slice(2);
assert.ok(work && (!mode || mode === "--compiler"), "usage: node check.mjs WORK [--compiler]");
const integration = mode && await import("../environment-authority-compiler/cases.mjs");
const cases = integration ? integration.cases : operations;
assert.equal(new Set(cases.map(item => item.name)).size, cases.length);
const directory = fs.mkdtempSync(path.resolve(work, "sources-"));
function native(level, args, populated = false) {
    const env = { ...process.env };
    for (const name of ["API_HOST", "DB_URL", "API_TOKEN"]) {
        if (populated) env[name] = "unrelated value for " + name;
        else delete env[name];
    }
    return spawnSync(path.resolve(work, "driver-O" + level), args, { encoding: "utf8", env });
}

// Interpose on the lexical definitions, leaving the source file intact.
let compiler = fs.readFileSync(new URL("../../../bootstrap/stage2/compiler.kofun", import.meta.url), "utf8");
let diagnostic, observations, inputs;
for (const [name, args, rest, tag] of [
    ["environment_query", "", "", "result"],
    ["authority_flow_query", ", hir: Text", ", hir", "inputs"],
]) {
    const signature = `fn ${name}(source: Text${args}) -> Text`;
    assert.equal(compiler.split(signature).length, 2, name);
    const value = tag === "inputs" ? "hir" : "value";
    compiler = compiler.replace(signature, signature.replace(name, name + "_real")) + `
${signature} {
    let value = ${name}_real(source${rest})
    print("@${tag}@" + ${value})
    return value
}
`;
}
const hosted = loadCompiler({
    source: compiler,
    validate: () => "",
    print(line) {
        if (line.startsWith("@result@")) observations.push(text(line.slice(8)));
        else if (line.startsWith("@inputs@")) inputs.push(...effects(text(line.slice(8))));
        else diagnostic += text(line) + "\n";
    },
});
const effects = value => value.split("\n").filter(line => line.startsWith("io|"));
function verifyEffects(item, rows, value) {
    // Observe the actual inputs before a losing operation is discarded.
    if (item.origins) assert.deepEqual(rows, item.origins.map(readOrigin), item.name);
    if (item.noEffects) assert.deepEqual(rows, [], item.name);
    if (item.code === "E350" || item.code === "E351") {
        const expected = item.eligible ? [readOrigin(item.eligible)] : [];
        assert.deepEqual(rows, expected, item.name);
    }
    if (item.facts) assert.deepEqual(rows, effects(value), item.name);
}
function parse(item, result) {
    const { name, code, primary, related, message, facts } = item;
    const status = facts ? 3 : 1;
    assert.equal(result.status, status, name + "\n" + result.stdout + result.stderr.slice(0, 180));
    const rows = result.stderr.split("\n");
    const first = rows.shift();
    assert.equal(first.split("|")[1], code, name + "\n" + first);
    if (primary) assert.equal(first, ["diagnostic", code, ...primary].join("|"), name);
    if (related) assert.equal(rows[0], ["related", ...related].join("|"), name);
    if (message) {
        assert.equal(result.stdout, `error[${code}]: ${message}\n`, name);
        assert.equal(rows.filter(line => line.startsWith("related|")).length, related ? 1 : 0, name);
    }
    assert.ok(result.stdout.startsWith("error[" + code + "]:"), name);
    if (facts) {
        const type = /\b(RootAuthority|EnvironmentAuthority|EnvironmentKey)\b(?!\.)/.exec(item.source)?.[0];
        const at = bytes(item.source).indexOf(type ?? "EnvironmentKey.parse");
        const subject = type ? "parameter type " + type : "builtin call `EnvironmentKey.parse`";
        assert.equal(result.stdout, `error[E2S10]: unsupported Core ${subject} at byte ${at}\n`, name);
    }
    const lines = rows.filter(line => line.startsWith("input|")).map(line => line.slice(6));
    const data = rows.filter(line => !/^(related|input)\|/.test(line)).join("\n");
    verifyEffects(item, lines, data);
    checkFacts(item, data);
    proveChecks(item, data);
    if (name === "pure-read") {
        assert.throws(() => verifyEffects(item, lines.slice(1), data), assert.AssertionError);
        assert.throws(() => verifyEffects(item, lines.toReversed(), data), assert.AssertionError);
    }
    if (name === "outside-pure") {
        assert.throws(() => verifyEffects(item, ["io|unapproved"], data), assert.AssertionError);
    }
    return { lines, data };
}

const keys = checkKeys(hosted, native);
const batches = new Map();
for (const [index, item] of cases.entries()) {
    let baseline;
    for (const pass of [0, 1]) {
        const prefix = path.join(directory, `program-${index}-${pass}`);
        const file = prefix + ".kofun";
        fs.writeFileSync(file, item.source);
        const outputs = [".c", ".ir", ".tokens"].map(suffix => prefix + suffix);
        const args = [file, ...outputs];
        const saved = outputs.map((file, i) => pass ? "saved-" + i : null);
        if (pass) outputs.forEach((file, i) => fs.writeFileSync(file, saved[i]));
        function preserved() {
            const actual = outputs.map(file => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
            assert.deepEqual(actual, saved, item.name);
        }
        for (const level of [0, 2]) {
            for (const entry of ["cli", "api"]) {
                const { status, stdout, stderr } = native(level, [entry, ...args], pass);
                const report = { status, stdout, stderr };
                if (!baseline) {
                    baseline = { report, ...parse(item, report) };
                    if (integration) integration.proveBoundary(item, report, parse);
                }
                assert.deepEqual(report, baseline.report, item.name + " " + entry + " O" + level);
                preserved();
            }
        }
        diagnostic = "";
        observations = [];
        inputs = [];
        const actual = hosted.compile_file(...args.map(bytes));
        assert.equal(Number(actual), baseline.report.status, item.name + "\n" + diagnostic);
        assert.equal(diagnostic, baseline.report.stdout, item.name);
        assert.equal(observations.length, 1, item.name);
        assert.equal(observations[0], item.facts ? baseline.data : diagnostic.trimEnd(), item.name);
        assert.deepEqual(inputs, baseline.lines, item.name);
        preserved();
        if (pass) batches.set(item.name, { args, ...baseline.report, preserved });
    }
}

const sequence = ["two-reads", "direct-pure", "reused-parent", "outside-pure", "read-unknown", "two-reads"];
const mixed = integration ? integration.mixed : [
    sequence, sequence.slice().reverse(), ["same-a", "same-b", "direct-pure"],
    ["owners-fetch-first", "owners-lookup-first", "owners-noise-first", "owners-noise-last"],
];
for (const names of mixed) {
    const records = names.map(name => batches.get(name));
    for (const level of [0, 2]) {
        for (const entry of ["cli", "api", "buffer"]) {
            const run = native(level, [entry, ...records.flatMap(item => item.args)]);
            assert.equal(run.stdout, records.map(row => row.stdout).join(""));
            assert.equal(run.stderr, records.map(row => row.stderr + "exit|" + row.status + "\n").join(""));
            assert.equal(run.status, records.at(-1).status);
            for (const row of records) row.preserved();
        }
    }
}
console.log(`PASS: ${keys} key and set decisions, ${cases.length} programs and mixed repeats agree across both adapters, both sources and O0/O2`);
