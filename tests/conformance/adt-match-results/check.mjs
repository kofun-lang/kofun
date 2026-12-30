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

function ordinary(sample, file) {
    const { name, expected: e } = sample;
    const files = [".c", ".ir", ".tokens"].map(ext => file + ext);
    const status = e.message ? 1 : sample.flat ? 0 : 3;
    const message = e.message ? diagnostic(e) : sample.flat ? "" :
        "error[E2S24]: general pattern syntax is parsed but not executable in Stage 2 Core at byte " +
        e.matches[0].start;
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
            if (status) assert.deepEqual(after, before, name + " published a failed check");
            else {
                assert.ok(after.every(product => product?.length));
                if (baseline) assert.deepEqual(after, baseline, name + " changed an executable product");
                baseline = after;
            }
        }
    }
}

const cases = samples();
assert.equal(new Set(cases.map(sample => sample.name)).size, cases.length);
let checked = 0;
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
    ordinary(sample, file);
}
assert.equal(detected, 7);
console.log("PASS: " + checked + " typed results, " + rejected + " exact refusals and " + detected +
    " rejected mutations, both sources, O0/O2, public API spans, repeat, relocation and output preservation");
