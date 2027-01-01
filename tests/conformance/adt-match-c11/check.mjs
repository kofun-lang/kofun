import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";
import { cases as patterns } from "./cases.mjs";
import { cases as continuations } from "./continuations.mjs";
import { cases as branches } from "./branches.mjs";
import { cases as order } from "./order.mjs";
import { cases as aggregateOrder } from "./aggregate-order.mjs";
import { cases as textOrder } from "./text-order.mjs";
import { cases as booleans } from "./bool-values.mjs";
import { cases as transfers } from "./transfers.mjs";
import { cases as argumentsTaken } from "./call-transfers.mjs";
import { checkPaths } from "./paths.mjs";
import { runPrograms } from "./runner.mjs";

const work = path.resolve(process.argv[2]);
const seeds = ["seed-O0", "seed-O2"].map(seed => path.join(work, seed));
function run(seed, args, status) {
    const p = spawnSync(seed, args, { encoding: "utf8", maxBuffer: 8 << 20 });
    if (p.error) throw p.error;
    const label = seed + " " + args.join(" ") + "\n";
    assert.equal(p.stderr, "", label + p.stderr);
    assert.equal(p.status, status, label + (p.signal ?? "") + p.stdout);
    return p.stdout;
}

let printed = "";
const host = loadCompiler({
    print(value) { printed += text(value) + "\n"; },
    validate(value) {
        const file = path.join(work, "validate.kofun");
        fs.writeFileSync(file, Buffer.from(value, "latin1"));
        return bytes(run(seeds[0], ["--validate", file], 0).trimEnd());
    },
});

// Check first publication and replacement under a different path. Later
// semantic errors may publish the parse products, but never executable C.
const prior = "previous output\n";
const moved = path.join(work, "移動");
fs.mkdirSync(moved, { recursive: true });
function compile(sample, root, engine) {
    const { name, source, error } = sample;
    const file = path.join(root, name + ".kofun");
    fs.writeFileSync(file, source);
    const products = [".c", ".ir", ".tokens"].map(ext => file + ext);
    for (const product of products) {
        if (root === moved) fs.writeFileSync(product, prior);
        else fs.rmSync(product, { force: true });
    }
    const status = Number(Boolean(error));
    const args = [file, ...products];
    let response;
    if (engine === host) {
        printed = "";
        const actual = Number(host.compile_file(...args.map(bytes)));
        assert.equal(actual, status, name + " hosted\n" + printed);
        response = printed;
    } else {
        response = run(engine, ["--compile-outcome", ...args], status);
    }
    const [c, ir, tokens] = products.map(product => {
        if (!fs.existsSync(product)) {
            assert.equal(root, work, name + " removed a prior product");
            return null;
        }
        const contents = fs.readFileSync(product, "utf8");
        assert.ok(contents.length, name + " empty product");
        return contents === prior ? null : contents;
    });
    if (error) {
        assert.equal(c, null, name + " published C");
        assert.equal(ir === null, tokens === null, name + " incomplete parse products");
        assert.ok(response.startsWith("error[" + error.code + "]: "), name + "\n" + response);
        if (error.message) assert.equal(response, error.message.trimEnd() + "\n", name);
    } else {
        assert.equal(response, products[0] + "\n", name);
        assert.ok(c && ir && tokens, name + " missing a successful product");
    }
    return { diagnostic: error ? response : null, c, ir, tokens };
}

const samples = patterns();
const inputs = [
    ...samples, ...continuations(), ...branches(), ...order(), ...booleans(), ...transfers(), ...argumentsTaken(),
    ...aggregateOrder(),
    ...textOrder(),
];
assert.equal(new Set(inputs.map(s => s.name)).size, inputs.length);
const positive = [];
const mixed = path.join(work, "mixed.kofun");
fs.writeFileSync(mixed, inputs.find(s => s.name === "mixed").source);
for (const sample of inputs) {
    const { name, error } = sample;
    const file = path.join(work, name + ".kofun");
    const expected = compile(sample, work, seeds[0]);
    for (const root of [work, moved]) {
        for (const engine of root === work ? [seeds[1], host] : [host, ...seeds]) {
            const actual = compile(sample, root, engine);
            assert.deepEqual(actual, expected, name + " differs between builds, runs or paths");
        }
    }
    for (const seed of seeds) {
        const api = run(seed, error ? ["--api", file] : ["--api", mixed, file], Number(Boolean(error)));
        assert.equal(api, expected.diagnostic ?? expected.ir, name + " API");
    }
    if (!error) positive.push({ ...sample, cPath: file + ".c" });
}
console.log("PASS: " + positive.length + " programs, " + (inputs.length - positive.length) +
    " refusals, matching O0/O2, hosted and API products on repeat and relocation");
checkPaths({ host, seeds, work, samples });
const conditions = { name: "path-conditions", cPath: path.join(work, "path-conditions.c"), output: "" };
const result = runPrograms({ work, cases: [...positive, conditions] });
console.log("PASS: " + result.executions + " strict C11 observations under O0, O2 and ASan/UBSan" +
    (result.analyzer ? " with GCC analyzer" : " (compiler lacks -fanalyzer)"));
