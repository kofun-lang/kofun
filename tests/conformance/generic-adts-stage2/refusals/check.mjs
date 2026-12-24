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
    assert.ok(!fs.existsSync(outputs[0]), `${name}: C half wrote C`);

    message = "";
    assert.equal(Number(compiler.compile_file(...args.map(bytes))), 1, `${name}: Kofun half exit status`);
    assert.equal(message, expected, `${name}: Kofun half diagnostic`);
    assert.ok(!fs.existsSync(outputs[0]), `${name}: Kofun half wrote C`);

    console.log(`PASS: ${name}: ${expected.slice(0, expected.indexOf(":"))}, no C`);
}
