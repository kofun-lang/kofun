/*
 * Each mistake is written twice: on concrete ADTs (`*.concrete.kofun`) and on
 * generic ones (`*.generic.kofun`). The concrete twin is refused today with the
 * code the generic one should report once generic ADTs execute. Until then the
 * generic twin stops at E2S148, and that is pinned too: the change that makes it
 * executable turns this red, and the expected text is then updated to the
 * concrete twin's code.
 *
 * Both halves of the pair must print the same diagnostic and write no C.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler, text } from "../../../../bootstrap/stage2/host-driver.mjs";

const directory = fileURLToPath(new URL(".", import.meta.url));
const root = path.resolve(directory, "../../../..");
const [native, work] = process.argv.slice(2);

let message = "";
const compiler = loadCompiler({
    source: fs.readFileSync(path.join(root, "bootstrap/stage2/compiler.kofun"), "utf8"),
    print: line => { message += text(line) + "\n"; },
    validate: () => "",
});

const cases = fs.readdirSync(directory).filter(name => name.endsWith(".kofun")).sort();
assert.equal(cases.length, 8, "case count");

for (const name of cases) {
    const source = path.join(directory, name);
    const expected = fs.readFileSync(source.replace(/\.kofun$/, ".stderr"), "utf8");
    const outputs = [".c", ".ir", ".tokens"].map(ext => path.join(work, name + ext));
    const args = [source, ...outputs];

    const result = spawnSync(native, ["--compile-outcome", ...args], { encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 1, `${name}: C half exit status`);
    assert.equal(result.stderr, "", `${name}: C half stderr`);
    assert.equal(result.stdout, expected, `${name}: C half diagnostic`);
    // E2S148 must leave no output at all; a concrete refusal may keep IR and tokens.
    const absent = expected.startsWith("error[E2S148]:") ? outputs : [outputs[0]];
    for (const file of absent) assert.ok(!fs.existsSync(file), `${name}: C half wrote ${file}`);

    message = "";
    assert.equal(Number(compiler.compile_file(...args.map(bytes))), 1, `${name}: Kofun half exit status`);
    assert.equal(message, expected, `${name}: Kofun half diagnostic`);
    for (const file of absent) assert.ok(!fs.existsSync(file), `${name}: Kofun half wrote ${file}`);

    console.log(`PASS: ${name}: ${expected.slice(0, expected.indexOf(":"))}, no C`);
}

// A refusal counts only if repairing the one mistake makes the program compile.
// Without this, a construct the slice does not support at all looks like a
// correct refusal.
const repairs = {
    foreign_constructor: ["let a: A = Just(1)", "let a: A = Some(1)"],
    foreign_pattern: ["Just(v) =>", "Some(v) =>"],
    missing_arm: ["        Some(v) => { return v },\n", "        None => { return 0 },\n        Some(v) => { return v },\n"],
    payload_type: ["Some(true)", "Some(1)"],
};
for (const [name, [mistake, repair]] of Object.entries(repairs)) {
    const original = fs.readFileSync(path.join(directory, name + ".concrete.kofun"), "utf8");
    assert.equal(original.split(mistake).length, 2, `${name}: the mistake occurs once`);
    const source = path.join(work, name + ".repaired.kofun");
    fs.writeFileSync(source, original.replace(mistake, repair));
    const outputs = [".c", ".ir", ".tokens"].map(ext => path.join(work, name + ".repaired" + ext));
    const args = [source, ...outputs];

    const result = spawnSync(native, ["--compile-outcome", ...args], { encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${name}: repaired C half: ${result.stdout}`);
    message = "";
    assert.equal(Number(compiler.compile_file(...args.map(bytes))), 0, `${name}: repaired Kofun half: ${message}`);

    console.log(`PASS: ${name}: compiles once the mistake is repaired`);
}

// The declaration-level refusals keep one source each, under the HIR contract.
// The executable path stops earlier today; when it gets further, it must report
// the code in the fixture's own `.stderr`.
const contract = path.join(root, "spec/generic-adt-hir-v1/fixtures");
for (const name of ["adt_direct_cycle", "adt_mutual_cycle", "mixed_cycle", "arity_mismatch",
    "unbound_parameter", "depth_exceeded", "instantiation_limit"]) {
    const outputs = [".c", ".ir", ".tokens"].map(ext => path.join(work, name + ext));
    const args = [path.join(contract, name + ".kofun"), ...outputs];
    const later = fs.readFileSync(path.join(contract, name + ".stderr"), "utf8").split(":")[0];

    const result = spawnSync(native, ["--compile-outcome", ...args], { encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 1, `${name}: C half exit status`);
    assert.ok(result.stdout.startsWith("error[E2S148]:"),
        `${name}: expected E2S148 today and ${later} once executable, got ${result.stdout}`);
    assert.ok(!fs.existsSync(outputs[0]), `${name}: C half wrote C`);

    message = "";
    assert.equal(Number(compiler.compile_file(...args.map(bytes))), 1, `${name}: Kofun half exit status`);
    assert.equal(message, result.stdout, `${name}: halves disagree`);
    assert.ok(!fs.existsSync(outputs[0]), `${name}: Kofun half wrote C`);

    console.log(`PASS: ${name}: error[E2S148] today, ${later} once executable, no C`);
}
