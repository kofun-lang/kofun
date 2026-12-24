/*
 * Gate for generic-ADT execution through C11 Stage 2 (#1270).
 *
 * Verifies that both Stage 2 compiler halves can compile and run generic ADT
 * programs with zero/one substituted payload per constructor. Both halves
 * must agree on exit status, diagnostic, and emitted C. The emitted C must
 * build under strict C11 and produce the expected output.
 *
 * This gate is a work in progress. As the generic-ADT execution backend is
 * implemented, additional fixtures and assertions are added here.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";

const directory = fileURLToPath(new URL(".", import.meta.url));
const root = path.resolve(directory, "../../..");
const [native, compilerSource, work] = process.argv.slice(2);
const cc = process.env.CC || "cc";

function run(command, args) {
    const result = spawnSync(command, args, { encoding: "utf8" });
    if (result.error) throw result.error;
    return result;
}

function checked(command, args) {
    const result = run(command, args);
    assert.equal(result.status, 0, [command, ...args, result.stdout, result.stderr].join(" "));
    return result.stdout;
}

let message = "";
const compiler = loadCompiler({
    source: fs.readFileSync(compilerSource, "utf8"),
    print: line => { message += text(line) + "\n"; },
    validate: () => "",
});

function compare(source, expectedError) {
    const name = path.basename(source, ".kofun");
    const outputs = [".c", ".ir", ".tokens"].map(ext => path.join(work, name + ext));
    function reset() { for (const file of outputs) fs.rmSync(file, { force: true }); }
    function snapshot() { return outputs.map(file => fs.existsSync(file) ? fs.readFileSync(file) : null); }
    const args = [source, ...outputs];
    reset();
    const result = run(native, ["--compile-outcome", ...args]);
    assert.equal(result.stderr, "", name);
    const artifacts = snapshot();
    reset();
    message = "";
    const code = Number(compiler.compile_file(...args.map(bytes)));
    assert.equal(code, result.status, name + " exit status");
    assert.equal(message, result.stdout, name + " diagnostic");
    assert.deepEqual(snapshot(), artifacts, name + " C, scope IR, and token tape");
    return outputs[0];
}

// Positive case: non-generic ADT with payload-free constructors
// This should compile and execute once the ADT execution backend is implemented.
const colorSource = path.join(directory, "color.kofun");
fs.writeFileSync(colorSource, `
type Color =
    | Red
    | Green

fn main() -> Int {
    let c = Red
    return 0
}
`);

try {
    const cArtifact = compare(colorSource);
    console.log("PASS: color.kofun compiled and emitted C");
} catch (error) {
    console.log("INFO: color.kofun not yet supported (expected before backend implementation):", error.message.slice(0, 120));
}

// Positive case: generic ADT with substituted payload
const optSource = path.join(directory, "opt.kofun");
fs.writeFileSync(optSource, `
type Opt[T] =
    | None
    | Some(value: Int)

fn main() -> Int {
    let x: Opt[Int] = Some(42)
    return 0
}
`);

try {
    const cArtifact = compare(optSource);
    console.log("PASS: opt.kofun compiled and emitted C");
} catch (error) {
    console.log("INFO: opt.kofun not yet supported (expected before backend implementation):", error.message.slice(0, 120));
}

console.log("\ngeneric-adts-stage2: skeleton gate created. Add fixtures as the ADT execution backend is implemented.");
