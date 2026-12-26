// #1878. This runner can replay the oracle data on a target that has just
// the Stage 2 CLI, Node and a C11 compiler. Only the checkout uses --hosted.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { verifyInstances } from "./instances.mjs";

const [manifest, directory, ...tools] = process.argv.slice(2);
assert.ok(tools.length, "usage: node check.mjs CASES.json WORK {SEED|--hosted} ...");
const read = file => fs.readFileSync(file, "utf8");
const corpus = JSON.parse(read(manifest));
fs.mkdirSync(directory, { recursive: true });
const work = fs.mkdtempSync(path.resolve(directory, "replay."));
process.env.TMPDIR = work;
const local = name => path.join(work, name);
const stem = file => path.basename(file, ".kofun");

function run(command, args, status = 0) {
    const result = spawnSync(command, args, { encoding: "utf8" });
    if (result.error) throw result.error;
    const label = [command, ...args].join(" ");
    assert.equal(result.status, status, label + "\n" + result.stdout + result.stderr);
    assert.equal(result.stderr, "", label + " stderr");
    return result.stdout;
}

let compileHosted;
if (tools.includes("--hosted")) {
    const { bytes, loadCompiler, text } = await import("../../../bootstrap/stage2/host-driver.mjs");
    let message = "";
    const hosted = loadCompiler({
        print: line => { message += text(line) + "\n"; },
        validate(source) {
            assert.doesNotMatch(source, /[^\x00-\x7f]/, "the focused corpus is ASCII");
            return "";
        },
    });
    compileHosted = (args, status) => {
        message = "";
        const code = Number(hosted.compile_file(...args.map(bytes)));
        assert.equal(code, status, args[0] + " hosted\n" + message);
        return message;
    };
}

// Each implementation writes into empty slots at the same paths. Compare
// checkpoints even on failure, independently requiring no C for rejections.
function compare(file, diagnostic) {
    const outputs = [".c", ".ir", ".tokens"].map(ext => local(stem(file) + ext));
    const args = [file, ...outputs];
    const status = diagnostic ? 1 : 0;
    let baseline;
    for (const tool of tools) {
        for (const output of outputs) fs.rmSync(output, { force: true });
        const label = stem(file) + " " + tool;
        const message = tool === "--hosted"
            ? compileHosted(args, status)
            : run(tool, ["--compile-outcome", ...args], status);
        const artifacts = outputs.map(output => fs.existsSync(output) ? fs.readFileSync(output) : null);
        if (diagnostic) {
            assert.equal(artifacts[0], null, label + " rejected C");
            assert.equal(message, diagnostic, label + " diagnostic and spans");
        } else {
            assert.equal(message, outputs[0] + "\n", label);
            assert.ok(artifacts[0]?.length, label + " did not emit C");
        }
        if (baseline) assert.deepEqual(artifacts, baseline, label + " C, IR and token tape");
        baseline = artifacts;
    }
    return outputs[0];
}

function execute(file, expected) {
    const cc = process.env.CC || "cc";
    const flags = ["-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic"];
    const exe = file + ".exe";
    for (const mode of [["-O0"], ["-O2"], ["-O1", "-g", "-fsanitize=address,undefined", "-fno-omit-frame-pointer"]]) {
        run(cc, [...flags, ...mode, file, "-o", exe]);
        assert.equal(run(exe, []), expected, path.basename(file) + " " + mode.join(" "));
    }
}

function accepted(file, expected, ir) {
    const output = compare(file);
    const emitted = read(output);
    const signatures = verifyInstances(emitted, ir);
    // Build the actual product first. Add independent C11 type checks in
    // a separate translation unit so they cannot hide an unused definition.
    execute(output, expected);
    const typed = output + ".signatures.c";
    fs.writeFileSync(typed, emitted + "\n" + signatures);
    run(process.env.CC || "cc", ["-std=c11", "-pedantic-errors", "-fsyntax-only", typed]);
    return emitted;
}

process.env.ASAN_OPTIONS = "detect_leaks=1:halt_on_error=1";
process.env.UBSAN_OPTIONS = "halt_on_error=1";
const names = new Set();
let executed = 0;
for (const { name, source, diagnostic, ir, expected } of corpus) {
    assert.match(name, /^[\w-]+$/);
    assert.ok(!names.has(name), "duplicate case " + name);
    names.add(name);
    const file = local(name + ".kofun");
    fs.writeFileSync(file, source);
    if (diagnostic) {
        compare(file, diagnostic);
        continue;
    }
    const emitted = accepted(file, expected, ir);
    ++executed;
    if (name === "positive") {
        // Keep the structural checks sensitive to duplicate definitions and
        // extra calls, even when output bytes would be unchanged.
        const duplicate = "static int64_t kofun_fn_gf_8_identity_Int(int64_t x) { return x; }";
        const unused = "static void extra(void) { (void)kofun_fn_gf_8_identity_Int(2); }";
        verifyInstances(emitted + "\n/* " + duplicate + unused + " */\n", ir);
        assert.throws(() => verifyInstances(emitted + "\n" + duplicate, ir), /one definition/);
        assert.throws(() => verifyInstances(emitted + "\n" + unused, ir), /every explicit call/);
        const repeat = local("repeat.kofun");
        fs.copyFileSync(file, repeat);
        assert.equal(read(compare(repeat)), emitted, "same input at another path changed emitted C");
    }
}
assert.ok(names.has("positive") && names.has("bound_print") && executed >= 5 && names.size - executed >= 33,
    "incomplete generic function corpus");
console.log("PASS: " + executed + " generic programs under strict C11 O0/O2 and ASan/UBSan, " +
    (names.size - executed) + " exact refusals without C, " + tools.length + " compiler runs per case");
