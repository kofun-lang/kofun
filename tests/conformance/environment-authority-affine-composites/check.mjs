// #1542. A real source unit passes, returns, takes and drops the authority
// composites. No source expression creates one, so a C probe in the same unit
// supplies the values and watches each authority be destroyed exactly once.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";

const here = fileURLToPath(new URL("./", import.meta.url));
const work = process.argv[2];
const file = name => path.join(work, name);
const read = filename => fs.readFileSync(filename, "utf8");
const program = read(path.join(here, "helpers.kofun"));
const main = "fn main(take root: RootAuthority) -> Int { return 0 }\n";
let printed = "";
const hosted = loadCompiler({ validate: () => "", print(v) { printed += text(v) + "\n"; } });

function run(binary, args) {
    const r = spawnSync(binary, args, { cwd: work, encoding: "utf8" });
    if (r.error) throw r.error;
    return r;
}

// Both halves must publish the same bytes and the same diagnostic.
function compile(name, source, expected = "") {
    const input = file(name + ".kofun");
    fs.writeFileSync(input, source);
    const artifacts = suffix => [".c", ".ir", ".tokens"].map(ext => file(name + suffix + ext));
    const seed = artifacts("");
    const other = artifacts(".host");
    const status = expected ? 1 : 0;
    const r = run(file("seed"), ["--compile-outcome", input, ...seed]);
    assert.equal(r.status, status, name + " " + r.stdout + r.stderr);
    printed = "";
    assert.equal(Number(hosted.compile_file(...[input, ...other].map(bytes))), status, name);
    assert.equal(printed, r.stdout.replace(seed[0], other[0]), name);
    for (let i = 0; i < seed.length; ++i) {
        const get = f => fs.existsSync(f) ? read(f) : null;
        assert.ok(get(seed[i]) === get(other[i]), "compiler disagreement for " + seed[i]);
    }
    if (expected) {
        assert.ok(r.stdout.startsWith("error[" + expected + "]:"), name + " " + r.stdout);
        assert.ok(!fs.existsSync(seed[0]), name);
        return "";
    }
    return read(seed[0]);
}

function once(source, match, replacement) {
    const parts = source.split(match);
    assert.equal(parts.length, 2, "expected one site for " + match);
    return parts[0] + replacement + parts[1];
}

function observe(source) {
    const names = [];
    for (const match of program.matchAll(/^fn (\w+)\(/gm)) {
        const fn = "kofun_env_fn_" + Buffer.byteLength(program.slice(0, match.index));
        assert.ok(source.includes("bool " + fn + "("), match[1]);
        names.push("#define helper_" + match[1] + " " + fn);
    }
    source = once(source, "kofun_env_alloc(size_t n) { return malloc(n); }",
        "kofun_env_alloc(size_t n) { return count_alloc(n); }");
    source = once(source, "kofun_env_free(void *p) { free(p); }",
        "kofun_env_free(void *p) { count_free(p); }");
    const entry = "static int kofun_root_entry(";
    source = once(source, entry, "static void probe_entry(KofunRootAuthority *, KofunRootIdentity);\n" + entry);
    const guard = source.match(/if \(!kofun_root_edit_borrow\((k_b\d+), invocation\)\) return 1;/);
    assert.ok(guard);
    source = once(source, guard[0], guard[0] + "\n    probe_entry(" + guard[1] + ", invocation);");
    return names.join("\n") + "\n" + source;
}

const product = observe(compile("helpers", program + "\n" + main));
function probe(source, optimization) {
    fs.writeFileSync(file("product.c"), source);
    const flags = ["-std=c11", "-pedantic", "-Wall", "-Wextra", "-Werror", optimization];
    const built = run(process.env.CC || "cc",
        [...flags, "-I", work, path.join(here, "probe.c"), "-o", file("probe")]);
    assert.equal(built.status, 0, built.stderr);
    return run(file("probe"), []);
}
for (const optimization of ["-O0", "-O2"]) {
    const ran = probe(product, optimization);
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(ran.stdout + ran.stderr, "");
}
console.log("PASS: partitions, failures and grant, restriction and split results move whole, match, give up fields and drop once");

// The probe has to notice a wrong cleanup order and a skipped one.
const pair = (first, second) =>
    "return kofun_env_authority_release(&v->" + first + ", root, invocation) &&\n" +
    "        kofun_env_authority_release(&v->" + second + ", root, invocation);";
for (const [name, match, replacement] of [
    ["reversed", pair("remainder", "delegated"), pair("delegated", "remainder")],
    ["skipped", "!kofun_env_authority_release(&v->delegated, root, invocation)) complete = false;",
        "0) complete = false;"],
]) assert.notEqual(probe(once(product, match, replacement), "-O0").status, 0, name);
console.log("PASS: reversed and skipped field cleanup are both detected");

const hold = "fn hold(take p: EnvironmentPartition) -> Int { return 2 }\n";
const result = "Result[EnvironmentAuthority, EnvironmentGrantError]";
const partitions = "Result[EnvironmentPartition, EnvironmentAttenuationFailure]";
const split = body => "fn f(take p: EnvironmentPartition) -> Int { " + body + " }";
const matched = ok => "fn f(take r: " + result + ") -> Int { match take r { Ok(a) => " + ok + ", Err(e) => { return 2 } }}";
for (const [name, code, source] of [
    ["twice", "E354", "fn f(take p: EnvironmentPartition) -> Int { let a = take p\n let b = take p\n return 1 }"],
    ["call-twice", "E354", "fn f(take p: EnvironmentPartition) -> Int { let a = hold(take p)\n let b = hold(take p)\n return 1 }"],
    ["after-move", "E354", "fn f(take p: EnvironmentPartition) -> EnvironmentPartition { let q = take p\n return p }"],
    ["branch", "E354", "fn f(take p: EnvironmentPartition, n: Int) -> Int { if n > 0 { let q = take p }\n let r = take p\n return 1 }"],
    ["result-twice", "E354", "fn f(take r: " + result + ") -> Int { let a = take r\n let b = take r\n return 1 }"],
    ["copy", "E353", "fn f(take p: EnvironmentPartition) -> Int { let a = p\n return 1 }"],
    ["no-mode", "E353", "fn f(p: EnvironmentPartition) -> Int { return 1 }"],
    ["result-no-mode", "E353", "fn f(r: " + result + ") -> Int { return 1 }"],
    ["borrow-return", "E355", "fn f(read p: EnvironmentPartition) -> EnvironmentPartition { return p }"],
    ["borrow-take", "E2S236", "fn f(read p: EnvironmentPartition) -> Int { let q = take p\n return 1 }"],
    ["implicit-call", "E2S236", "fn f(take p: EnvironmentPartition) -> Int { return hold(p) }"],
    ["wrong-kind", "E2S236", "fn f(take p: EnvironmentAttenuationFailure) -> Int { return hold(take p) }"],
    ["edit", "E2S236", "fn f(edit p: EnvironmentPartition) -> Int { return 1 }"],
    ["field-twice", "E354", split("let a = take p.delegated\n let b = take p.delegated\n return 1")],
    ["field-branch-twice", "E354", split("if 1 > 0 { let a = take p.delegated }\n let b = take p.delegated\n return 1")],
    ["field-after-whole", "E354", split("let q = take p\n let a = take p.delegated\n return 1")],
    ["whole-after-field", "E354", split("let a = take p.delegated\n let q = take p\n return 1")],
    ["call-after-field", "E354", split("let a = take p.delegated\n return hold(take p)")],
    ["reason-after-move", "E354", "fn why(r: EnvironmentAttenuationReason) -> Int { return 1 }\nfn f(take e: EnvironmentAttenuationFailure) -> Int { let g = take e\n return why(e.reason) }"],
    ["arm-whole-after-field", "E354", "fn f(take r: Result[EnvironmentPartition, EnvironmentAttenuationFailure]) -> Int { match take r { Ok(p) => { let a = take p.remainder\n return hold(take p) }, Err(e) => { return 2 } } }"],
    ["field-copy", "E353", split("let a = p.delegated\n return 1")],
    ["field-bare", "E2S236", split("return hold(p.delegated)")],
    ["field-of-borrow", "E2S236", "fn f(read p: EnvironmentPartition) -> Int { let a = take p.delegated\n return 1 }"],
    ["field-of-field", "E2S236", split("let a = take p.delegated.x\n return 1")],
    ["wrong-field", "E2S122", split("let a = take p.authority\n return 1")],
    ["reason-take", "E2S122", "fn f(take e: EnvironmentAttenuationFailure) -> Int { let r = take e.reason\n return 1 }"],
    ["nested-matched-again", "E354", "fn f(take r: " + result + ", take q: " + partitions + ") -> Int { match take r { Ok(a) => { match take q { Ok(p) => { let x = 1 }, Err(e) => { let y = 2 } } }, Err(g) => { let z = 3 } }\n match take q { Ok(p) => { return 1 }, Err(e) => { return 2 } } }"],
    ["question", "E2S236", "fn f(take r: " + result + ") -> Int { let a = (take r)?\n return 1 }"],
    ["while-break", "E2S236", split("while 1 > 0 { let a = take p.delegated\n break }\n return 1")],
    ["for-loop", "E2S236", split("for i in 0..3 { let a = take p.delegated }\n return 1")],
    ["destructure", "E2S35", split("let { delegated, remainder } = take p\n return 1")],
    ["match-partition", "E2S236", split("match take p { _ => { return 1 } }")],
    ["arm-twice", "E354", matched("{ let x = take a\n let y = take a\n return 1 }")],
    ["arm-branch", "E354", matched("{ if 1 > 0 { let x = take a }\n let y = take a\n return 1 }")],
    ["arm-copy", "E353", matched("{ let x = a\n return 1 }")],
    ["matched-again", "E354", "fn f(take r: " + result + ") -> Int { match take r { Ok(a) => { let x = 1 }, Err(e) => { let y = 2 } }\n match take r { Ok(a) => { return 1 }, Err(e) => { return 2 } } }"],
    ["matched-then-used", "E354", "fn f(take r: " + result + ") -> " + result + " { match take r { Ok(a) => { let x = 1 }, Err(e) => { let y = 2 } }\n return r }"],
    ["match-without-take", "E2S236", "fn f(take r: " + result + ") -> Int { match r { Ok(a) => { return 1 }, Err(e) => { return 2 } } }"],
    ["match-borrow", "E2S236", "fn f(read r: " + result + ") -> Int { match take r { Ok(a) => { return 1 }, Err(e) => { return 2 } } }"],
    ["match-guard", "E2S236", "fn f(take r: " + result + ") -> Int { match take r { Ok(a) if 1 > 0 => { return 1 }, Err(e) => { return 2 } } }"],
    ["match-value", "E2S236", "fn f(take r: " + result + ") -> Int { let v = match take r { Ok(a) => 1, Err(e) => 2 }\n return v }"],
    ["match-one-arm", "E2S236", "fn f(take r: " + result + ") -> Int { match take r { Ok(a) => { return 1 } } }"],
    ["match-same-arm", "E2S236", "fn f(take r: " + result + ") -> Int { match take r { Ok(a) => { return 1 }, Ok(b) => { return 2 } } }"],
    ["match-call", "E2S236", "fn g(take r: " + result + ") -> " + result + " { return r }\nfn f(take r: " + result + ") -> Int { match g(take r) { Ok(a) => { return 1 }, Err(e) => { return 2 } } }"],
]) compile(name, source + "\n" + hold + "\n" + main, code);
console.log("PASS: reuse, partial values, copies, borrow escapes and unsupported shapes are refused before output");

// A program's own type of the same name stays an ordinary value.
const own = compile("user-type",
    "type EnvironmentPartition = { a: Int }\n" +
    "fn twice(p: EnvironmentPartition) -> Int { let q = p\n return q.a + p.a }\n" +
    "fn sink(take a: EnvironmentAuthority) -> Int { return 1 }\n" + main);
assert.doesNotMatch(own, /KofunEnvironmentPartition|kofun_env_partition/);
// A unit without a composite does not carry the composite runtime.
const plain = compile("authority-only",
    "fn sink(take a: EnvironmentAuthority) -> Int { return 1 }\n" + main);
assert.match(plain, /kofun_env_authority_release/);
assert.doesNotMatch(plain, /KofunEnvironmentPartition|kofun_env_retain_composites/);
console.log("PASS: same-named user types and composite-free units are unchanged");
