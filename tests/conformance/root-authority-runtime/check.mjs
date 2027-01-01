// #1536. Execute ordinary compiler output first. Probe the same translation
// unit with counted transitions and forced failures, without a mock issuer.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler } from "../../../bootstrap/stage2/host-driver.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = path.join(root, "bin/kofun");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "kofun-root-authority-"));
const file = name => path.join(work, name);
const read = filename => fs.readFileSync(filename, "utf8");
const hosted = loadCompiler({ validate: () => "", print() {} });
const failure = "error[R010]: operator `//` failed: division by zero\n";
function run(binary, args, status = 0, stderr = "") {
    const result = spawnSync(binary, args, { cwd: work, encoding: "utf8" });
    if (result.error) throw result.error;
    const detail = [binary, ...args, result.stdout.slice(-180), result.stderr.slice(-520)].join(" ");
    assert.equal(result.status, status, detail);
    assert.equal(result.stderr, stderr, detail);
    return result.stdout;
}

const parameter = "take root: RootAuthority";
const main = (body, binding = parameter) => `fn main(${binding}) -> Int { ${body} }\n`;
const program = `fn quotient(n: Int) -> Int { return 12 // n }
fn main(take root: RootAuthority) -> Int {
    let arguments = args()
    let n = len(arguments)
    print(to_text(n))
    if n == 0 { return quotient(n) }
    if n == 1 { return 9 }
    return quotient(n)
}
`;

function build(name, source) {
    const input = file(name + ".kofun");
    const output = file(name);
    fs.writeFileSync(input, source);
    run(cli, ["build", input, "-o", output, "--emit-c", output + ".c"]);
    const generated = read(output + ".c");
    const files = [".c", ".ir", ".tokens"].map(ext => output + ".host" + ext);
    assert.equal(Number(hosted.compile_file(...[input, ...files].map(bytes))), 0, name);
    assert.ok(read(files[0]) === generated, name + " differs between compiler halves");
    for (const f of files.slice(1)) {
        if (fs.existsSync(f)) assert.doesNotMatch(read(f), /kofun_root_|entry-candidate\||transfer\|kofun\.environment-authority/);
    }
    return generated;
}

function once(source, match, replacement) {
    const parts = source.split(match);
    assert.equal(parts.length, 2, "expected one instrumentation site for " + match);
    return parts[0] + replacement + parts[1];
}

function observe(source) {
    for (const [site, counter] of [
        ["kofun_root.phase = ROOT_ISSUED;", "issues"],
        ["kofun_root.phase = ROOT_ENTERED;", "moves"],
        ["kofun_root.phase = ROOT_RELEASED;", "retirements"],
        ["return kofun_root.phase == ROOT_ENTERED", "borrows"],
    ]) source = once(source, site, `++${counter}; ` + site);
    const guard = source.match(/if \(!kofun_root_edit_borrow\((k_b\d+), invocation\)\) return 1;/);
    assert.ok(guard, "entry must check its own parameter");
    source = once(source, guard[0], `entered(${guard[1]}, invocation.generation); ` + guard[0]);
    source = once(source, "if (kofun_root_issue() &&",
        "if (kofun_root_issue() && (fault != DUPLICATE || kofun_root_issue()) &&");
    const release = "if (!kofun_root_edit_borrow(root, invocation)) return false;";
    source = once(source, release,
        "++releases; if (fault == OMIT_RELEASE) return true; " + release);
    const finish = "if (!kofun_root_finish() || kofun_failed)";
    return once(source, finish,
        "if (fault == REPEAT_RELEASE) CHECK(!kofun_root_release(&root, invocation));\n    " + finish);
}

function unsupported() {
    const input = file("unused.kofun");
    const output = file("unsupported");
    const native = "kofun native: unsupported function Core at byte 19: native Core function parameters require Int or Text";
    for (const [target, diagnostic] of [
        ["x86_64-linux", native], ["aarch64-linux", native],
        ["wasm32", "kofun wasm32: line 1: wasm32 Core accepts only Int parameters"],
        ["wasm32-hostabi1", "kofun wasm32: line 1: expected `:` after Text parameter"],
    ]) {
        for (const prior of [false, true]) {
            fs.rmSync(output, { force: true });
            if (prior) fs.writeFileSync(output, "previous");
            assert.equal(run(cli, ["build", input, "--target", target, "-o", output], 1, diagnostic + "\n"), "");
            if (prior) assert.equal(read(output), "previous");
            else assert.ok(!fs.existsSync(output), target);
        }
    }
}

try {
    const plain = build("plain", main("print(81) return 7", ""));
    assert.doesNotMatch(plain, /KofunRoot|kofun_root_|ROOT_ISSUED/);
    assert.equal(run(file("plain"), [], 7), "81\n");
    for (const [name, body, code] of [
        ["unused", "let n = 2 return n", 2],
        ["default", "", 0],
        ["shadow", "let root = 6 return root", 6],
        ["nested", "let data = stage2_bytes_empty() if true { return 3 } return 1", 3],
    ]) {
        const generated = build(name, main(body));
        assert.match(generated, /kofun_root_entry\(KofunRootAuthority \*k_b\d+,/);
        assert.equal(run(file(name), [], code), "");
    }
    const generated = build("invocation", program);
    assert.equal(run(file("invocation"), [], 1, failure), "0\n");
    assert.equal(run(file("invocation"), ["one"], 9), "1\n");
    assert.equal(run(file("invocation"), ["one", "two"], 6), "2\n");
    console.log("PASS: C11 root opt-in, zero-argument compatibility, argv, nested exits and structured failure");

    fs.writeFileSync(file("product.c"), observe(generated));
    const probe = fileURLToPath(new URL("probe.c", import.meta.url));
    for (const level of ["-O0", "-O2"]) {
        run(process.env.CC || "cc", ["-std=c11", "-pedantic", "-Wall", "-Wextra", "-Werror", level,
            "-I", work, probe, "-o", file("probe")]);
        const expected = "2\n0\n1\n0\n2\n1\n2\n" + "2\n".repeat(10000);
        assert.ok(run(file("probe"), [], 0, failure.repeat(2)) === expected, level + " unexpected entry count");
    }
    console.log("PASS: single issue, checked transfer, reused storage, stale and copied handles, terminal cleanup and backstop");
    unsupported();
    console.log("PASS: unsupported native and Wasm targets preserve their refusals and prior outputs");
} finally {
    fs.rmSync(work, { recursive: true, force: true });
}
