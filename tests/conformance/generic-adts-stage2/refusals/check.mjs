/*
 * Each mistake is written twice: on concrete ADTs (`*.concrete.kofun`) and on
 * generic ones (`*.generic.kofun`). The generic twin must report the concrete
 * twin's code, and must compile once the one mistake is repaired. Each
 * twin pins its whole diagnostic, including the owner and the byte offset.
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
    const generic = name.endsWith(".generic.kofun");
    const golden = fs.readFileSync(source.replace(/\.kofun$/, ".stderr"), "utf8");
    if (generic) {
        const twin = fs.readFileSync(source.replace(/\.generic\.kofun$/, ".concrete.stderr"), "utf8");
        assert.equal(golden.split(":")[0], twin.split(":")[0], `${name}: differs from concrete error code`);
    }
    const outputs = [".c", ".ir", ".tokens"].map(ext => path.join(work, name + ext));
    const args = [source, ...outputs];

    const result = spawnSync(native, ["--compile-outcome", ...args], { encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 1, `${name}: C half exit status`);
    assert.equal(result.stderr, "", `${name}: C half stderr`);
    assert.equal(result.stdout, golden, `${name}: C half diagnostic`);
    assert.ok(!fs.existsSync(outputs[0]), `${name}: C half wrote C`);

    message = "";
    assert.equal(Number(compiler.compile_file(...args.map(bytes))), 1, `${name}: Kofun half exit status`);
    assert.equal(message, golden, `${name}: Kofun half diagnostic`);
    assert.ok(!fs.existsSync(outputs[0]), `${name}: Kofun half wrote C`);

    if (name === "foreign_pattern.generic.kofun") {
        const hir = text(compiler.build_scope_hir(bytes(fs.readFileSync(source, "utf8"))));
        assert.match(hir, /^binding\|\d+\|\d+\|v\|immutable\|unavailable\|/m,
            "a foreign constructor supplies no type for the recovery binding");
    }

    console.log(`PASS: ${name}: ${golden.split(":")[0]}, no C`);
}

// A refusal counts only if repairing the one mistake makes the program compile.
// Without this, a construct the slice does not support at all looks like a
// correct refusal.
const repairs = {
    "foreign_constructor.concrete": ["let a: A = Just(1)", "let a: A = Some(1)"],
    "foreign_constructor.generic": ["let a: Opt[Int] = Just(1)", "let a: Opt[Int] = Some(1)"],
    "foreign_pattern.concrete": ["Just(v) =>", "Some(v) =>"],
    "foreign_pattern.generic": ["Just(v) =>", "Some(v) =>"],
    "missing_arm.concrete": ["        Some(v) => { return v },\n", "        None => { return 0 },\n        Some(v) => { return v },\n"],
    "missing_arm.generic": ["        Some(v) => { return v },\n", "        None => { return 0 },\n        Some(v) => { return v },\n"],
    "payload_type.concrete": ["Some(true)", "Some(1)"],
    "payload_type.generic": ["Some(true)", "Some(1)"],
};
for (const [name, [mistake, repair]] of Object.entries(repairs)) {
    const original = fs.readFileSync(path.join(directory, name + ".kofun"), "utf8");
    assert.equal(original.split(mistake).length, 2, `${name}: the mistake occurs once`);
    const source = path.join(work, name + ".repaired.kofun");
    fs.writeFileSync(source, original.replace(mistake, repair));
    const outputs = [".c", ".ir", ".tokens"].map(ext => path.join(work, name + ".repaired" + ext));
    const args = [source, ...outputs];

    const result = spawnSync(native, ["--compile-outcome", ...args], { encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${name}: repaired C half: ${result.stdout}`);
    const artifacts = outputs.map(file => fs.readFileSync(file));
    assert.ok(artifacts.every(bytes => bytes.length), `${name}: empty artifact after repair`);
    outputs.forEach(file => fs.unlinkSync(file));
    message = "";
    assert.equal(Number(compiler.compile_file(...args.map(bytes))), 0, `${name}: repaired Kofun half: ${message}`);
    assert.deepEqual(outputs.map(file => fs.readFileSync(file)), artifacts, `${name}: repaired artifacts differ`);

    console.log(`PASS: ${name}: compiles once the mistake is repaired`);
}

// The declaration-level refusals keep one source each, under the HIR contract,
// and report the code in the fixture's own `.stderr`.
const contract = path.join(root, "spec/generic-adt-hir-v1/fixtures");
for (const name of ["adt_direct_cycle", "adt_mutual_cycle", "mixed_cycle", "arity_mismatch",
    "unbound_parameter", "depth_exceeded", "instantiation_limit"]) {
    const outputs = [".c", ".ir", ".tokens"].map(ext => path.join(work, name + ext));
    const args = [path.join(contract, name + ".kofun"), ...outputs];
    const later = fs.readFileSync(path.join(contract, name + ".stderr"), "utf8").split(":")[0];

    const result = spawnSync(native, ["--compile-outcome", ...args], { encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.status, 1, `${name}: C half exit status`);
    assert.ok(result.stdout.startsWith(later + ":"), `${name}: expected ${later}, got ${result.stdout}`);
    assert.ok(!fs.existsSync(outputs[0]), `${name}: C half wrote C`);

    message = "";
    assert.equal(Number(compiler.compile_file(...args.map(bytes))), 1, `${name}: Kofun half exit status`);
    assert.equal(message, result.stdout, `${name}: halves disagree`);
    assert.ok(!fs.existsSync(outputs[0]), `${name}: Kofun half wrote C`);

    console.log(`PASS: ${name}: ${later}, no C`);
}
