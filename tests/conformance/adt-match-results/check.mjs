import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import { samples } from "./cases.mjs";
import { mutations, verify } from "./model.mjs";

const directory = path.resolve(process.argv[2]);
const local = name => path.join(directory, name);
const seeds = ["seed-O0", "seed-O2"];
const snapshot = files => files.map(file => fs.existsSync(file) ? fs.readFileSync(file) : null);
let printed = "";
function run(seed, args, expected) {
    const p = spawnSync(local(seed), args, { encoding: "utf8", maxBuffer: 8 << 20 });
    if (p.error) throw p.error;
    assert.equal(p.stderr, "", seed + " " + args[1] + "\n" + p.stderr);
    assert.equal(p.status, expected, seed + " " + args[1] + "\n" + p.stdout);
    return p.stdout;
}

const host = loadCompiler({
    print(value) { printed += text(value) + "\n"; },
    validate(value) {
        const file = local("validate.kofun");
        fs.writeFileSync(file, Buffer.from(value, "latin1"));
        return bytes(run(seeds[0], ["--validate", file], 0).trimEnd());
    },
});

function diagnostic({ code = "E2S30", message, start }) {
    return "error[" + code + "]: " + message + " at byte " + start;
}

// A successful join can still reach an independent Core boundary after
// parsing. Require the same ordinary diagnostic and products in both builds.
function coreBoundary({ name, source, expected }) {
    const match = expected.matches[0];
    const input = Buffer.from(source);
    if (match.position === "argument" && match.type === "Bool") {
        const at = input.indexOf("x: Bool");
        assert.ok(at >= 0, name);
        return "error[E2S15]: Core parameters must have type Int, Text, a concrete enum, " +
            "or a nominal record at byte " + at;
    }
    if (name === "text-list") {
        return "error[E2S157]: Stage 2 function list signatures require List[Int] or a bounded record list at byte " +
            input.indexOf("List[Text]");
    }
    const start = match.arms[0].start;
    if (name === "record-list") {
        return "error[E2S32]: bind record construction to an explicitly typed immutable record " +
            "before using it at byte " + (start + 1);
    }
    if (name === "propagates") {
        return "error[E2S190]: optionals do not propagate, and this `?` operand is `Int?`; convert it " +
            "with `ok_or(error)?` at byte " + (start + 1) + "; operand at byte " + start;
    }
    return "";
}

function ordinary(sample, file) {
    const { name, expected: e } = sample;
    const files = [".c", ".ir", ".tokens"].map(ext => file + ext);
    const message = e.message ? diagnostic(e) : coreBoundary(sample);
    const status = Number(Boolean(message));
    const span = e.message && (!e.code || e.code === "E2S30") ? e.start + ".." + e.end + " " : "";
    let baseline;
    for (const seed of seeds) {
        assert.equal(run(seed, ["--api", file], status), status ? span + message + "\n" : "", name + " API");
    }
    for (const prior of [false, true]) {
        for (const engine of [...seeds, "hosted"]) {
            for (const output of files) {
                if (prior) fs.writeFileSync(output, "previous " + output);
                else fs.rmSync(output, { force: true });
            }
            const before = snapshot(files);
            let response;
            if (engine === "hosted") {
                printed = "";
                assert.equal(Number(host.compile_file(...[file, ...files].map(bytes))), status, name + "\n" + printed);
                response = printed;
            } else {
                response = run(engine, ["--compile-outcome", file, ...files], status);
            }
            assert.equal(response, (message || files[0]) + "\n", name + " " + engine);
            const after = snapshot(files);
            if (e.message) {
                assert.deepEqual(after, before, name + " published a failed check");
                continue;
            }
            if (status) {
                assert.deepEqual(after[0], before[0], name + " published C after a Core refusal");
                assert.match(after[1].toString(), /^kofun-stage2-ir\/v1\n/);
                assert.match(after[2].toString(), /^kofun-token-tape\/v1\n/);
            }
            const products = status ? after.slice(1) : after;
            assert.ok(products.every(product => product?.length));
            if (baseline) assert.deepEqual(products, baseline, name + " changed a product");
            baseline = products;
        }
    }
    return status === 0;
}

const cases = samples();
assert.equal(new Set(cases.map(sample => sample.name)).size, cases.length);
let checked = 0;
let emitted = 0;
let rejected = 0;
let detected = 0;
for (const sample of cases) {
    const { name, source, expected } = sample;
    const file = local(name + ".kofun");
    fs.writeFileSync(file, source);
    const failed = Boolean(expected.message);
    if (failed) rejected++;
    else checked++;
    for (const logical of ["unit.kofun", "moved/照合.kofun"]) {
        const args = [bytes(source), bytes(logical)];
        const result = text(host.adt_match_results(...args));
        assert.equal(text(host.adt_match_results(...args)), result, name + " repeat");
        for (const seed of seeds) {
            const command = ["--results", file, logical];
            assert.equal(run(seed, command, Number(failed)), result, name + " " + seed);
            assert.equal(run(seed, command, Number(failed)), result, name + " repeat " + seed);
        }
        if (failed) {
            assert.equal(result, diagnostic(expected), name);
        } else {
            const ownership = run(seeds[0], ["--ownership", file, logical], 0);
            verify(sample, result, ownership, logical);
            if (logical === "unit.kofun") detected += mutations(sample, result, ownership, logical);
        }
    }
    if (ordinary(sample, file)) emitted++;
}
assert.equal(detected, 7);
assert.equal(checked - emitted, 8, "unexpected change to the independent Core boundaries");
console.log("PASS: " + checked + " typed results, " + emitted + " C outputs, eight Core boundaries, " +
    rejected + " exact refusals and " + detected +
    " rejected mutations, both sources, O0/O2, public API spans, repeat, relocation and output preservation");
