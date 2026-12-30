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

function run(command, args, status = 0, stderr = "") {
    const result = spawnSync(command, args, { encoding: "utf8" });
    if (result.error) throw result.error;
    const label = [command, ...args].join(" ");
    assert.equal(result.status, status, label + "\n" + result.stdout + result.stderr);
    assert.equal(result.stderr, stderr, label + " stderr");
    return result.stdout;
}

const scopeComment = "# 宣言\n";
let compileHosted, scopeHosted;
if (tools.includes("--hosted")) {
    const { bytes, loadCompiler, text } = await import("../../../bootstrap/stage2/host-driver.mjs");
    let message = "";
    const hosted = loadCompiler({
        print: line => { message += text(line) + "\n"; },
        validate(source) {
            // Only the byte-offset control has a fixed UTF-8 comment.
            const comment = bytes(scopeComment);
            const body = source.startsWith(comment) ? source.slice(comment.length) : source;
            assert.doesNotMatch(body, /[^\x00-\x7f]/, "unexpected non-ASCII fixture");
            return "";
        },
    });
    scopeHosted = (args, status) => {
        message = "";
        const ok = args.length === 2
            ? hosted.emit_scope_hir_file(...args.map(bytes))
            : hosted.emit_scope_hir_v2_file(...args.map(bytes));
        assert.equal(ok ? 0 : 1, status, args[0] + " hosted\n" + message);
        return message;
    };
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

// A raw query uses offsets in the input file. A successful C specialization
// cannot supply those offsets for a generic function declaration.
function checkScopeHeads() {
    const main = "fn main() -> Int { return 0 }";
    const id = "fn id[T](x: T) -> T { return x }";
    const after = main + " " + id;
    const call = id + " fn main() -> Int { return id[Int](7) }";
    const malformed = at => "error[E2S03]: malformed function at byte " + at;
    const generic = at => "error[E2S175]: scope HIR cannot project generic function declarations at byte " + at;
    const same = "error[E2S35]: scope-HIR input and output must be distinct";
    const cases = [
        ["plain", main, ""],
        ["comment", "# " + id + "\n" + main, ""],
        ["string", 'fn main() { print("fn id[T]") }', ""],
        ["first", id + " " + main, generic(5), malformed(0)],
        ["later", after, generic(35), malformed(30)],
        ["unicode", scopeComment + after, generic(44), malformed(39)],
        ["visible", "pub " + id + " " + main, generic(9), malformed(4)],
        ["call", call, generic(5), malformed(0)],
        ["same", id, same],
        ["unclosed", "fn broken(x: Int", malformed(0)],
        ["missing", main + " fn broken -> Int { return 1 }", malformed(30)],
        ["not-fn", "unknown id[T](x: T) -> T { return x }", malformed(0)],
        ["syntax", id + ' fn main() { print("no end) }', "error[E2S01]: unterminated string at byte 51"],
        ["pattern", id + " fn main() { match true { value .. other => { print(1) }, _ => { print(2) }, } }",
            "error[E2S58]: invalid pattern (unsupported-range-pattern) at bytes 58..73"],
    ];
    for (const [name, source, first, second = first] of cases) {
        for (const prior of [false, true]) {
            const input = local("scope-" + name + (prior ? "-again" : "") + ".kofun");
            fs.writeFileSync(input, source + "\n");
            if (["plain", "first", "later", "call"].includes(name)) compare(input);
            for (const [flag, diagnostic] of [["--emit-scope-hir", first], ["--emit-scope-hir-v2", second]]) {
                const output = name === "same" ? input : input + ".hir";
                const args = [input, output];
                if (flag.endsWith("-v2")) args.push("src/input.kofun");
                let baseline;
                for (const tool of tools) {
                    if (output !== input) {
                        if (prior) fs.writeFileSync(output, "prior HIR\n");
                        else fs.rmSync(output, { force: true });
                    }
                    const status = diagnostic ? 1 : 0;
                    const message = tool === "--hosted"
                        ? scopeHosted(args, status) : run(tool, [flag, ...args], status);
                    const label = [name, flag, tool].join(" ");
                    assert.equal(message, diagnostic ? diagnostic + "\n" : "", label);
                    if (!diagnostic) {
                        const hir = read(output);
                        assert.ok(hir && hir !== "prior HIR\n", label);
                        baseline ??= hir;
                        assert.equal(hir, baseline, label);
                    } else if (output !== input) {
                        if (prior) assert.equal(read(output), "prior HIR\n", label);
                        else assert.ok(!fs.existsSync(output), label);
                    }
                    assert.equal(read(input), source + "\n", label);
                }
            }
        }
    }
    console.log("PASS: raw and scoped HIR agree across compilers on " + cases.length + " function heads and prior outputs");
}
checkScopeHeads();

const cc = process.env.CC || "cc";
const analyzer = spawnSync(cc, ["-std=c11", "-fanalyzer", "-x", "c", "-c", "-",
    "-o", local("probe.o")], { input: "int probe;\n" }).status === 0;
function execute(file, expected, failure = "") {
    const flags = ["-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic"];
    const exe = file + ".exe";
    if (analyzer) run(cc, [...flags, "-O0", "-fanalyzer", "-c", file, "-o", file + ".o"]);
    for (const mode of [["-O0"], ["-O2"], ["-O1", "-g", "-fsanitize=address,undefined", "-fno-omit-frame-pointer"]]) {
        run(cc, [...flags, ...mode, file, "-o", exe]);
        assert.equal(run(exe, [], failure ? 1 : 0, failure), expected, path.basename(file) + " " + mode.join(" "));
    }
}

const paths = new Map();
// A Text parameter shares the ordinary const char * ABI. The runtime
// owns its storage. Use fresh backing allocations and reclaim each exactly
// once after both success and failure, so ASan can observe lifetime errors.
function checkTextLifetime(output, emitted, ordinary) {
    const symbol = ordinary ? "pick" : "gf_4_pick_Int_Text";
    const probe = output + ".lifetime.c";
    fs.writeFileSync(probe, `#define main kofun_example_main
${emitted}
#undef main
#include <stdlib.h>
int main(void) {
    for (int i = 0; i < 4096; ++i) {
        char *buffer = malloc(32);
        if (!buffer) return 1;
        snprintf(buffer, 32, "text %d", i);
        const int failed = i % 2;
        kofun_failed = failed;
        const char *result = kofun_fn_${symbol}(1, buffer);
        int mismatch = strcmp(result, failed ? "" : buffer);
        free(buffer);
        if (mismatch || kofun_failed != failed) return 2;
    }
    return 0;
}
`);
    execute(probe, "");
}

function accepted(file, expected, ir, modes) {
    const output = compare(file);
    const emitted = read(output);
    const signatures = verifyInstances(emitted, ir);
    if (stem(file).startsWith("paths")) paths.set(stem(file), signatures);
    if (modes) {
        const bindings = read(local(stem(file) + ".ir")).trimEnd().split("\n")
            .map(line => line.split("|"))
            .filter(row => row[0] === "binding" && ["read", "take"].includes(row[6]))
            .map(row => [row[3], row[5], row[6]].join(":"));
        assert.deepEqual(bindings.sort(), [...modes].sort(), stem(file) + " parameter modes");
    }
    // Build the actual product first. Add independent C11 type checks in
    // a separate translation unit so they cannot hide an unused definition.
    execute(output, expected);
    if (stem(file) === "mode-order" || stem(file) === "mode-order-ordinary") {
        checkTextLifetime(output, emitted, stem(file).endsWith("-ordinary"));
    }
    const typed = output + ".signatures.c";
    fs.writeFileSync(typed, emitted + "\n" + signatures);
    run(process.env.CC || "cc", ["-std=c11", "-pedantic-errors", "-fsyntax-only", typed]);
    return emitted;
}

process.env.ASAN_OPTIONS = "detect_leaks=1:halt_on_error=1";
process.env.UBSAN_OPTIONS = "halt_on_error=1";
// Ordinary comparisons use a separate emitter. If the first argument
// fails, neither the second argument nor the branch may run.
for (const input of [1, 0]) {
    const file = local("condition-" + input + ".kofun");
    fs.writeFileSync(file, `fn mark(x: Int) -> Int {
    print(x)
    return 10 // x
}
fn add(read a: Int, take b: Int) -> Int { return a + b }
fn main() -> Int {
    if add(mark(${input}), mark(2)) == 15 { print(15) }
    return 0
}
`);
    execute(compare(file), input ? "1\n2\n15\n" : "0\n",
        input ? "" : "error[R010]: operator `//` failed: division by zero\n");
}
// Grouping and arithmetic can hide a call below the argument's first
// token. All three print the first marker before the second marker.
const order = local("order-compound.kofun");
fs.writeFileSync(order, `fn mark(x: Int) -> Int { print(x)
    return x }
fn pick(read a: Int, take b: Int) -> Int { return b }
fn main() {
    print(pick((mark(1)), mark(2)))
    print(pick(0 + mark(3), mark(4)))
    print(pick(-mark(5), mark(6) + 1))
}
`);
execute(compare(order), "1\n2\n2\n3\n4\n4\n5\n6\n7\n");

// A pipeline takes its first parameter from the subject. Its explicit
// argument remains readable when only that first parameter transfers.
// A concatenation computes a fresh subject even if it ends in a binding.
// A second stage consumes the entire preceding call, including its effect.
const pipe = local("order-pipeline.kofun");
fs.writeFileSync(pipe, `fn pick(take first: Text, read second: Text) -> Text { return second }
fn echo(read item: Text) -> Text {
    print("echo")
    return item
}
fn pass(take item: Text) -> Text { return item }
fn repeat(read item: Text) -> Text {
    let head: Text = "head"
    print(head |> pick(item))
    print((item + item) |> pick(item))
    return item |> echo() |> pass()
}
fn main() { print(repeat("tail")) }
`);
execute(compare(pipe), "tail\ntail\necho\ntail\n");
const names = new Set();
let executed = 0;
for (const { name, source, diagnostic, ir, expected, modes } of corpus) {
    assert.match(name, /^[\w-]+$/);
    assert.ok(!names.has(name), "duplicate case " + name);
    names.add(name);
    const file = local(name + ".kofun");
    fs.writeFileSync(file, source);
    if (diagnostic) {
        compare(file, diagnostic);
        continue;
    }
    const emitted = accepted(file, expected, ir, modes);
    ++executed;
    if (name === "positive") {
        // Keep the structural checks sensitive to duplicate definitions and
        // extra calls, even when output bytes would be unchanged.
        const duplicate = "static int64_t kofun_fn_gf_8_identity_Int(int64_t x) { return x; }";
        const unused = "static void extra(void) { (void)kofun_fn_gf_8_identity_Int(2); }";
        verifyInstances(emitted + "\n/* " + duplicate + unused + " */\n", ir);
        assert.throws(() => verifyInstances(emitted + "\n" + duplicate, ir), /one definition/);
        assert.throws(() => verifyInstances(emitted + "\n" + unused, ir), /every explicit call/);
    }
    if (name === "paths" || name === "positive") {
        const repeat = local("repeat.kofun");
        fs.copyFileSync(file, repeat);
        assert.equal(read(compare(repeat)), emitted, "same input at another path changed emitted C");
    }
}
assert.ok(paths.get("paths"), "missing transitive program");
assert.equal(paths.get("paths-reverse"), paths.get("paths"), "traversal order changed instance identities");
assert.ok(names.has("positive") && names.has("bound_print") && names.has("nested") &&
    names.has("mode-order") && names.has("nine-deep") && names.has("nine-tuples") &&
    names.has("expression-64") && names.has("expression-65") && names.has("mode-substituted") &&
    names.has("mode-template-order") && names.has("mode-long-local") && names.has("mode-borrow-label") &&
    names.has("mode-pipe-tail") && names.has("mode-borrow-group-pipeline") &&
    executed >= 23 && names.size - executed >= 65,
    "incomplete generic function corpus");
console.log("PASS: " + executed + " generic programs under strict C11 O0/O2 and ASan/UBSan, " +
    (names.size - executed) + " exact refusals without C, " + tools.length + " compiler runs per case" +
    (analyzer ? ", GCC analyzer clean" : ""));

if (tools.includes("--hosted")) {
    const { checkMixed } = await import("./mixed.mjs");
    checkMixed({ corpus, local, run, execute, tools, compileHosted, scopeHosted });
}
