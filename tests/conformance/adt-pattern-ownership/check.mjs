import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import { declarationTypeId, primitiveTypeId } from "../../../spec/generic-adt-hir-v1/model.mjs";
import { ownerId } from "../adt-pattern-hir/expected.mjs";
import { positive, negative } from "./cases.mjs";
import { proveModel, verify } from "./model.mjs";

const directory = path.resolve(process.argv[2]);
const seeds = ["seed-O0", "seed-O2"];
const logical = "unit.kofun";
const local = name => path.join(directory, name);
const snapshot = files => files.map(f => fs.existsSync(f) ? fs.readFileSync(f) : null);
function run(name, args, status) {
    const result = spawnSync(local(name), args, { encoding: "utf8", maxBuffer: 8 << 20 });
    if (result.error) throw result.error;
    assert.equal(result.stderr, "", name + " " + args[1] + "\n" + result.stderr);
    assert.equal(result.status, status, name + " " + args[1] + "\n" + result.stdout);
    return result.stdout;
}
let printed;
const host = loadCompiler({
    print(value) { printed += text(value) + "\n"; },
    validate(source) {
        const file = local("validate.kofun");
        fs.writeFileSync(file, Buffer.from(source, "latin1"));
        return bytes(run("seed-O0", ["--validate", file], 0).trimEnd());
    },
});

function compile(sample, file, prior) {
    if (!sample.cli) return;
    const files = [".c", ".ir", ".tokens"].map(ext => file + ext);
    const args = [file, ...files];
    const status = sample.cli === "ok" ? 0 : sample.cli === "general" ? 3 : 1;
    let expected = sample.cliDiagnostic ?? sample.diagnostic;
    if (sample.cli === "general") {
        const at = sample.source.indexOf("{ ", sample.source.indexOf("match ")) + 2;
        expected = "error[E2S24]: general pattern syntax is parsed but not executable in Stage 2 Core at byte " + at;
    }
    if (sample.cli === "concrete") {
        const at = sample.source.indexOf("match take v") + "match take ".length;
        expected = "error[E2S32]: concrete enum binding `v` is match-only in this Core slice at byte " + at;
    }
    if (sample.cli === "bounded") {
        const at = sample.source.indexOf("match take v") + "match take ".length;
        expected = "error[E2S32]: `match take` scrutinee must be the bounded Result[Fixed[S], DecimalError] at byte " + at;
    }
    let baseline;
    for (const engine of [...seeds, "hosted"]) {
        for (const output of files) {
            if (prior) fs.writeFileSync(output, "previous " + output);
            else fs.rmSync(output, { force: true });
        }
        const before = snapshot(files);
        let message;
        if (engine === "hosted") {
            printed = "";
            assert.equal(Number(host.compile_file(...args.map(bytes))), status, sample.name + "\n" + printed);
            message = printed;
        } else {
            const diagnostic = run(engine, ["--api", file], status);
            assert.equal(diagnostic, status ? expected + "\n" : "", sample.name + " API " + engine);
            assert.deepEqual(snapshot(files), before);
            message = run(engine, ["--compile-outcome", ...args], status);
        }
        assert.equal(message, (expected ?? files[0]) + "\n", sample.name + " " + engine);
        const after = snapshot(files);
        if (!status) assert.ok(after.every(product => product?.length));
        else if (["bounded", "concrete", "flat"].includes(sample.cli)) {
            // The existing flat checker and Result-only lowering refuse after parsing.
            assert.deepEqual(after[0], before[0]);
            assert.match(after[1].toString(), /^kofun-stage2-ir\/v1\n/);
            assert.match(after[2].toString(), /^kofun-token-tape\/v1\n/);
        } else assert.deepEqual(after, before, sample.name + " published a failed check");
        if (baseline) assert.deepEqual(after, baseline, sample.name + " " + engine);
        baseline = after;
    }
}

// A physical move or a new logical file name does not change the nominal
// owner. The inner field is appended to the outer constructor's actual path.
const seen = new Map();
function checkIdentity(sample, trace) {
    const lines = trace.split("\n").map(line => line.split("|"));
    const first = lines.find(row => row[0] === "snapshot");
    const owner = ownerId("item");
    assert.equal(first[1], owner + ".m0");
    assert.equal(first[4], owner + ".l0");
    if (sample.name.startsWith("or")) {
        assert.deepEqual(lines.find(row => row[0] === "arm"), ["arm", owner + ".m0.a0", "2"]);
    }
    if (!["guard", "guard-reordered", "nested", "nested-reversed"].includes(sample.name)) return;
    const inner = declarationTypeId(logical, "Opt", "adt") + ".c1:0";
    const outer = declarationTypeId(logical, "Wrap", "adt") + ".c1:0";
    const nested = sample.name.startsWith("nested");
    const identity = lines.find(row => row[0] === "binding").slice(1, 6);
    assert.deepEqual(identity, [owner + ".m0.a0.b0", "x", primitiveTypeId("Text"),
        nested ? outer + "," + inner : inner, nested ? "read" : "take"]);
    if (seen.has(nested)) assert.deepEqual(identity, seen.get(nested));
    seen.set(nested, identity);
}

function check(sample) {
    const { name, source, diagnostic, events, copyType } = sample;
    const input = bytes(source);
    let first;
    for (const relocated of [false, true]) {
        const file = local((relocated ? "again-" : "") + name + ".kofun");
        fs.writeFileSync(file, source);
        const unit = relocated ? "src/relocated.kofun" : logical;
        const hir = events && text(host.adt_pattern_document(input, bytes(unit), 65536n));
        let expected = diagnostic;
        for (const engine of [...seeds, "hosted"]) {
            const trace = engine === "hosted"
                ? text(host.adt_pattern_ownership(input, bytes(unit)))
                : run(engine, ["--ownership", file, unit], diagnostic ? 1 : 0);
            if (expected !== undefined) assert.equal(trace, expected, name + " " + engine);
            expected = trace;
            if (events) {
                assert.deepEqual(verify(hir, trace, copyType), events, name);
                checkIdentity(sample, trace);
                if (name === "guard" || name === "nested-guards") proveModel(hir, trace);
            }
        }
        if (events && relocated) {
            assert.notEqual(expected, first);
            assert.deepEqual(expected.split("\n").slice(2), first.split("\n").slice(2), name);
        }
        first = expected;
        compile(sample, file, relocated);
        assert.equal(fs.readFileSync(file, "utf8"), source);
    }
}

const successes = positive();
const refusals = negative();
assert.equal(new Set([...successes, ...refusals].map(item => item.name)).size, successes.length + refusals.length);
for (const sample of [...successes, ...refusals]) check(sample);
console.log("PASS: " + successes.length + " ownership paths and " + refusals.length +
    " exact refusals, both compiler sources, O0/O2, relocation, eleven rejected mutations");
