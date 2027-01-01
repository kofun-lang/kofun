import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import { families } from "./families.mjs";
import { checkOutput, withCalls } from "../adt-pattern-hir/execute.mjs";
import { cellBoundary, examples, limits, mixed } from "./cases.mjs";

const directory = process.argv[2];
const local = name => path.join(directory, name);
const seeds = ["seed-O0", "seed-O2"];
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

function expected({ name, code, start, end, part, type, witness, output, reason }) {
    if (output) return output;
    if (reason) return "error[" + code + "]: " + reason + " at byte " + start + "\n";
    assert.ok(start >= 0 && end >= start, name);
    if (code === "E2S26") return "error[E2S26]: unreachable match " + part + " at bytes " + start + ".." + end + "\n";
    assert.equal(code, "E2S25");
    return "error[E2S25]: non-exhaustive match on `" + type + "`; missing pattern `" + witness +
        "` at bytes " + start + ".." + end + "\n";
}

function check(sample, { projection = false, repeat = false } = {}) {
    const { name, source, code } = sample;
    const input = local(name + ".kofun");
    const files = [".c", ".ir", ".tokens"].map(ext => local(name + ext));
    fs.writeFileSync(input, source);
    if (projection) {
        const hir = local(name + ".hir");
        const args = ["--emit-adt-pattern-hir", input, hir, "unit.kofun"];
        assert.equal(run("seed-O0", args, 0), "");
        const document = fs.readFileSync(hir, "utf8");
        assert.match(document, /^kofun-adt-pattern-hir\/v1\n/);
        if (name === "guarded-then-wildcard") {
            assert.equal(document.match(/\|wildcard\|/g)?.length, 2);
            assert.doesNotMatch(document, /\|constructor\|/);
        } else {
            assert.match(document, /\nnode\|.*\|constructor\|/);
        }
        assert.match(document, /\nalternative\|/);
        if (name === "guarded" || name === "or-guarded-binding") {
            assert.match(document, /\nbinding\|/);
            assert.match(document, /\nguard\|/);
        }
        // A logical name changes the file record alone.
        fs.rmSync(hir);
        args[3] = "src/renamed.kofun";
        assert.equal(run("seed-O2", args, 0), "");
        const other = fs.readFileSync(hir, "utf8");
        assert.notEqual(other, document);
        assert.equal(other.split("\n").slice(2).join("\n"), document.split("\n").slice(2).join("\n"));
    }
    if (code === undefined) fs.writeFileSync(input, withCalls(source, sample.checks));
    const status = sample.status ?? (code ? 1 : 0);
    const diagnostic = code ? expected(sample) : files[0] + "\n";
    let baseline;
    for (const engine of [...seeds, "hosted"]) {
        // Every invocation starts with absent or distinct sentinel files.
        // Require identical diagnostics after relocation as well.
        for (const prior of repeat ? [false, true] : [false]) {
            const file = prior ? local("relocated-" + name + ".kofun") : input;
            if (prior) fs.copyFileSync(input, file);
            for (const output of files) {
                if (prior) fs.writeFileSync(output, "prior " + output + "\n");
                else fs.rmSync(output, { force: true });
            }
            const before = snapshot(files);
            const args = [file, ...files];
            if (engine === "hosted") {
                printed = "";
                assert.equal(Number(host.compile_file(...args.map(bytes))), status, name + "\n" + printed);
                assert.equal(printed, diagnostic, name);
            } else {
                assert.equal(run(engine, ["--compile-outcome", ...args], status), diagnostic, name);
            }
            const after = snapshot(files);
            if (sample.parseProducts) {
                // Core signature errors and unsupported flat syntax retain the parse products.
                assert.deepEqual(after[0], before[0], name);
                assert.match(after[1].toString(), /^kofun-stage2-ir\/v1\n/);
                assert.match(after[2].toString(), /^kofun-token-tape\/v1\n/);
                if (baseline) assert.deepEqual(after.slice(1), baseline, name + " " + engine);
                else baseline = after.slice(1);
            } else if (code) assert.deepEqual(after, before, name + " " + engine + " published a rejected program");
            else {
                assert.ok(after.every(file => file?.length), name);
                if (baseline) assert.deepEqual(after, baseline, name + " " + engine);
                baseline = after;
            }
        }
    }
    if (sample.checks) checkOutput(files[0], sample.checks);
}

const simple = [...examples(), ...families()];
for (const sample of simple) check(sample, { projection: true, repeat: true });
const controls = mixed();
for (const sample of controls) check(sample, { repeat: !!sample.parseProducts });
console.log("PASS: " + simple.length + " projected matches and " + controls.length +
    " compatibility cases agree in both compiler sources, including output transactions");

const bounds = limits();
for (const sample of bounds) check(sample);
for (const sample of cellBoundary()) {
    const file = local(sample.name + ".kofun");
    fs.writeFileSync(file, sample.source);
    const files = [".c", ".ir", ".tokens"].map(ext => file + ext);
    for (const f of files) fs.writeFileSync(f, "previous " + f);
    const prior = snapshot(files);
    const result = run("small", ["--compile-outcome", file, ...files], 1);
    assert.equal(result, expected(sample));
    assert.deepEqual(snapshot(files), prior);
    const hosted = host.adt_pattern_projection(bytes(sample.source), bytes("unit.kofun"), 3n, true, 65536n);
    assert.equal(text(hosted) + "\n", result);
}
console.log("PASS: " + bounds.length + " production boundaries and two reduced cell checks, including 65536 and 65537 visits");
